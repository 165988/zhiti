use std::future::Future;
use std::sync::Arc;

use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    ToolAnnotations,
};
use rmcp::service::{MaybeSendFuture, RequestContext};
use rmcp::{ErrorData as McpError, RoleServer, ServerHandler};
use serde_json::Value;
use tauri::AppHandle;

use crate::mcp::tools;

const INSTRUCTIONS: &str = "知题题库接口。你负责自己看图识别与切题，本服务只负责落盘。\
典型流程：paper_import 导入试卷 → 用 paper_get 拿到的 filePath 自己读图、切出每道题的原图 → \
question_create 上传题目原图与 regions → question_set_content 写入识别出的题干与公式。\
只接受 PDF 与图片，其它格式先自行转换。删除类工具不可恢复。";

/// 只读工具：不改动题库。
const READ_ONLY: &[&str] = &[
    "library_stats",
    "paper_list",
    "paper_get",
    "question_list",
    "question_get",
    "knowledge_list",
];

/// 破坏性工具：会删除数据且不可恢复。
const DESTRUCTIVE: &[&str] = &["paper_delete", "question_delete"];

pub struct ZhitiServer {
    app: AppHandle,
}

impl ZhitiServer {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

fn to_rmcp_tool(tool: tools::Tool) -> Tool {
    let schema = match tool.schema {
        Value::Object(map) => map,
        _ => Default::default(),
    };
    let read_only = READ_ONLY.contains(&tool.name);
    let destructive = DESTRUCTIVE.contains(&tool.name);
    Tool::new(tool.name, tool.description, Arc::new(schema)).with_annotations(
        ToolAnnotations::from_raw(
            None,
            Some(read_only),
            Some(destructive),
            Some(false),
            Some(false),
        ),
    )
}

impl ServerHandler for ZhitiServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("zhiti", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }

    fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> impl Future<Output = Result<ListToolsResult, McpError>> + MaybeSendFuture + '_ {
        std::future::ready(Ok(ListToolsResult::with_all_items(
            tools::list().into_iter().map(to_rmcp_tool).collect(),
        )))
    }

    fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> impl Future<Output = Result<CallToolResponse, McpError>> + MaybeSendFuture + '_ {
        let app = self.app.clone();
        async move {
            let name = request.name.to_string();
            let args = Value::Object(request.arguments.unwrap_or_default());
            // 落盘会锁数据库并读写文件，放到阻塞线程池，避免卡住异步运行时
            let outcome =
                tokio::task::spawn_blocking(move || tools::call(&app, &name, &args)).await;
            let result = match outcome {
                Ok(Ok(value)) => {
                    let text = serde_json::to_string_pretty(&value).unwrap_or_default();
                    let mut result = CallToolResult::success(vec![ContentBlock::text(text)]);
                    result.structured_content = Some(value);
                    result
                }
                Ok(Err(message)) => CallToolResult::error(vec![ContentBlock::text(message)]),
                Err(failure) => CallToolResult::error(vec![ContentBlock::text(format!(
                    "工具执行失败：{failure}"
                ))]),
            };
            Ok(result.into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_tool_metadata_with_annotations() {
        let converted: Vec<Tool> = tools::list().into_iter().map(to_rmcp_tool).collect();
        let delete = converted
            .iter()
            .find(|tool| tool.name == "question_delete")
            .expect("删除工具应存在");
        let annotations = delete.annotations.as_ref().expect("应带注解");
        assert_eq!(annotations.destructive_hint, Some(true));
        assert_eq!(annotations.read_only_hint, Some(false));

        let list = converted
            .iter()
            .find(|tool| tool.name == "paper_list")
            .expect("列表工具应存在");
        assert_eq!(
            list.annotations
                .as_ref()
                .and_then(|item| item.read_only_hint),
            Some(true)
        );
        assert!(list.input_schema.contains_key("type"));
    }
}
