pub mod server;
pub mod tools;

use std::fs;
use std::net::{Ipv4Addr, SocketAddrV4, TcpListener as StdTcpListener};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::Router;
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State as TauriState};
use tokio::runtime::Runtime;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::mcp::server::ZhitiServer;
use crate::paths;

pub const DEFAULT_PORT: u16 = 39217;
const CONFIG_FILE: &str = "mcp.json";
const PORT_ATTEMPTS: u16 = 20;
/// 与 tools 侧的文件上限匹配：上传试卷与题目截图走 base64。
const MAX_REQUEST_BODY_BYTES: usize = 256 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConfig {
    pub enabled: bool,
    pub port: u16,
    pub token: String,
}

impl Default for McpConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            port: DEFAULT_PORT,
            token: new_token(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub token: String,
    pub endpoint: String,
    pub error: String,
}

struct Server {
    stop: CancellationToken,
    runtime: Runtime,
}

#[derive(Default)]
pub struct McpState {
    server: Mutex<Option<Server>>,
    error: Mutex<String>,
}

fn error(message: impl std::fmt::Display) -> String {
    message.to_string()
}

fn new_token() -> String {
    Uuid::new_v4().simple().to_string()
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(error)?;
    fs::create_dir_all(&dir).map_err(error)?;
    Ok(dir.join(CONFIG_FILE))
}

pub fn read_config(app: &AppHandle) -> McpConfig {
    let path = match config_path(app) {
        Ok(path) => path,
        Err(_) => return McpConfig::default(),
    };
    let parsed = fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<McpConfig>(&text).ok());
    match parsed {
        Some(config) if !config.token.is_empty() => config,
        _ => {
            let config = McpConfig::default();
            let _ = write_config(app, &config);
            config
        }
    }
}

fn write_config(app: &AppHandle, config: &McpConfig) -> Result<(), String> {
    let text = serde_json::to_string_pretty(config).map_err(error)?;
    paths::write_text_atomic(&config_path(app)?, &text)
}

fn bind(port: u16) -> Result<(StdTcpListener, u16), String> {
    let mut last = String::new();
    for offset in 0..PORT_ATTEMPTS {
        let candidate = port.saturating_add(offset);
        let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, candidate);
        match StdTcpListener::bind(address) {
            Ok(listener) => {
                let actual = listener
                    .local_addr()
                    .map(|address| address.port())
                    .unwrap_or(candidate);
                return Ok((listener, actual));
            }
            Err(failure) => last = format!("{candidate}：{failure}"),
        }
    }
    Err(format!("无法监听本地端口（{last}）"))
}

/// 按当前配置启动服务；未启用时什么都不做。
pub fn start(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<McpState>();
    stop_server(&state);

    let config = read_config(app);
    if !config.enabled {
        set_error(&state, "");
        return Ok(());
    }

    let (listener, port) = match bind(config.port) {
        Ok(bound) => bound,
        Err(message) => {
            set_error(&state, &message);
            return Err(message);
        }
    };
    listener.set_nonblocking(true).map_err(error)?;

    if port != config.port {
        let mut next = config.clone();
        next.port = port;
        let _ = write_config(app, &next);
    }

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(error)?;

    let stop = CancellationToken::new();
    let handle = app.clone();
    let token = config.token.clone();
    let shutdown = stop.clone();
    runtime.spawn(async move {
        let service = StreamableHttpService::new(
            move || Ok(ZhitiServer::new(handle.clone())),
            Arc::new(LocalSessionManager::default()),
            StreamableHttpServerConfig::default()
                .with_cancellation_token(shutdown.clone())
                .with_json_response(true)
                .with_max_request_body_bytes(MAX_REQUEST_BODY_BYTES),
        );
        let router = Router::new()
            .fallback_service(service)
            .layer(middleware::from_fn_with_state(token, authorize));

        let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
            return;
        };
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move { shutdown.cancelled().await })
            .await;
    });

    if let Ok(mut guard) = state.server.lock() {
        *guard = Some(Server { stop, runtime });
    }
    set_error(&state, "");
    Ok(())
}

fn stop_server(state: &McpState) {
    if let Ok(mut guard) = state.server.lock() {
        if let Some(server) = guard.take() {
            server.stop.cancel();
            server.runtime.shutdown_background();
        }
    }
}

fn set_error(state: &McpState, message: &str) {
    if let Ok(mut guard) = state.error.lock() {
        *guard = message.to_string();
    }
}

fn status_of(app: &AppHandle, state: &McpState) -> McpStatus {
    let config = read_config(app);
    let running = state
        .server
        .lock()
        .map(|guard| guard.is_some())
        .unwrap_or(false);
    let failure = state
        .error
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default();
    McpStatus {
        enabled: config.enabled,
        running,
        port: config.port,
        endpoint: format!("http://127.0.0.1:{}/mcp", config.port),
        token: config.token,
        error: failure,
    }
}

fn token_from_query(query: &str) -> Option<String> {
    query.split('&').find_map(|pair| {
        let (key, value) = pair.split_once('=')?;
        (key == "token").then(|| value.to_string())
    })
}

fn authorized(request: &Request, token: &str) -> bool {
    let headers = request.headers();
    if let Some(value) = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
    {
        if let Some(bearer) = value.strip_prefix("Bearer ") {
            if bearer.trim() == token {
                return true;
            }
        }
    }
    if let Some(value) = headers
        .get("x-zhiti-token")
        .and_then(|value| value.to_str().ok())
    {
        if value.trim() == token {
            return true;
        }
    }
    request
        .uri()
        .query()
        .and_then(token_from_query)
        .is_some_and(|value| value == token)
}

/// 令牌校验：Authorization: Bearer、X-Zhiti-Token 头或 ?token= 查询参数任一匹配即可。
async fn authorize(State(token): State<String>, request: Request, next: Next) -> Response {
    if authorized(&request, &token) {
        return next.run(request).await;
    }
    (
        StatusCode::UNAUTHORIZED,
        axum::Json(serde_json::json!({ "error": "invalid token" })),
    )
        .into_response()
}

#[tauri::command(async)]
pub fn mcp_status(app: AppHandle, state: TauriState<'_, McpState>) -> McpStatus {
    status_of(&app, &state)
}

#[tauri::command(async)]
pub fn mcp_set_enabled(
    app: AppHandle,
    state: TauriState<'_, McpState>,
    enabled: bool,
) -> Result<McpStatus, String> {
    let mut config = read_config(&app);
    config.enabled = enabled;
    write_config(&app, &config)?;
    start(&app)?;
    Ok(status_of(&app, &state))
}

#[tauri::command(async)]
pub fn mcp_set_port(
    app: AppHandle,
    state: TauriState<'_, McpState>,
    port: u16,
) -> Result<McpStatus, String> {
    if port < 1024 {
        return Err("端口需在 1024~65535 之间".to_string());
    }
    let mut config = read_config(&app);
    config.port = port;
    write_config(&app, &config)?;
    start(&app)?;
    Ok(status_of(&app, &state))
}

#[tauri::command(async)]
pub fn mcp_regenerate_token(
    app: AppHandle,
    state: TauriState<'_, McpState>,
) -> Result<McpStatus, String> {
    let mut config = read_config(&app);
    config.token = new_token();
    write_config(&app, &config)?;
    start(&app)?;
    Ok(status_of(&app, &state))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_config_is_enabled_with_token() {
        let config = McpConfig::default();
        assert!(config.enabled);
        assert_eq!(config.port, DEFAULT_PORT);
        assert_eq!(config.token.len(), 32);
        assert_ne!(config.token, McpConfig::default().token);
    }

    #[test]
    fn binds_localhost_only() {
        let (listener, port) = bind(0).unwrap();
        let address = listener.local_addr().unwrap();
        assert_eq!(address.ip().to_string(), "127.0.0.1");
        assert!(port >= 1024);
    }

    #[test]
    fn reads_token_from_query() {
        assert_eq!(token_from_query("token=abc").as_deref(), Some("abc"));
        assert_eq!(token_from_query("a=1&token=abc").as_deref(), Some("abc"));
        assert_eq!(token_from_query("a=1"), None);
    }
}
