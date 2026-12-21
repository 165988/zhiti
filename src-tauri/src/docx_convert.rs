use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use tauri::ipc::Response;

/// 转换超时：Word 冷启动较慢，超时后放弃并让前端退回 docx-preview 渲染。
const TIMEOUT: Duration = Duration::from_secs(180);

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .map(PathBuf::from)
        .filter(|dir| dir.is_dir())
}

/// 从注册表读取已注册的 Word 可执行文件路径（覆盖 Click-to-Run 与 MSI 两种安装方式）。
fn word_from_registry() -> Option<PathBuf> {
    for root in [
        r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\winword.exe",
        r"HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\winword.exe",
    ] {
        let Ok(output) = Command::new("reg")
            .args(["query", root, "/ve"])
            .stderr(Stdio::null())
            .output()
        else {
            continue;
        };
        let text = String::from_utf8_lossy(&output.stdout);
        for line in text.lines() {
            if let Some((_, value)) = line.split_once("REG_SZ") {
                let path = PathBuf::from(value.trim().trim_matches('"'));
                if path.is_file() {
                    return Some(path);
                }
            }
        }
    }
    None
}

fn find_word() -> Option<PathBuf> {
    if let Some(path) = word_from_registry() {
        return Some(path);
    }
    for base in [env_dir("ProgramFiles"), env_dir("ProgramFiles(x86)")]
        .into_iter()
        .flatten()
    {
        for office in ["Office16", "Office15"] {
            let candidate = base
                .join("Microsoft Office")
                .join("root")
                .join(office)
                .join("WINWORD.EXE");
            if candidate.is_file() {
                return Some(candidate);
            }
            let legacy = base
                .join("Microsoft Office")
                .join(office)
                .join("WINWORD.EXE");
            if legacy.is_file() {
                return Some(legacy);
            }
        }
    }
    None
}

fn find_soffice() -> Option<PathBuf> {
    for base in [env_dir("ProgramFiles"), env_dir("ProgramFiles(x86)")]
        .into_iter()
        .flatten()
    {
        let candidate = base.join("LibreOffice").join("program").join("soffice.exe");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// 等待子进程，超时则强制结束（不触碰用户自己打开的 Word 窗口）。
fn wait_with_timeout(mut child: Child) -> Result<Output, String> {
    let deadline = Instant::now() + TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if Instant::now() > deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("转换超时".to_string());
                }
                thread::sleep(Duration::from_millis(200));
            }
            Err(e) => return Err(format!("等待转换进程失败：{e}")),
        }
    }
    child
        .wait_with_output()
        .map_err(|e| format!("读取转换结果失败：{e}"))
}

const WORD_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
$source = $env:ZITI_DOCX_IN
$target = $env:ZITI_PDF_OUT
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
$word.AutomationSecurity = 3
try {
  $doc = $word.Documents.Open($source, $false, $true)
  $doc.SaveAs2($target, 17)
  $doc.Close(0)
} finally {
  $word.Quit()
}
"#;

fn convert_with_word(input: &Path, output: &Path) -> Result<(), String> {
    let child = Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            WORD_SCRIPT,
        ])
        .env("ZITI_DOCX_IN", input)
        .env("ZITI_PDF_OUT", output)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动 Word 转换失败：{e}"))?;
    let result = wait_with_timeout(child)?;
    if !result.status.success() || !output.is_file() {
        return Err("Word 转换失败".to_string());
    }
    Ok(())
}

fn convert_with_soffice(soffice: &Path, input: &Path, out_dir: &Path) -> Result<PathBuf, String> {
    let child = Command::new(soffice)
        .args([
            "--headless",
            "--norestore",
            "--nolockcheck",
            "--convert-to",
            "pdf",
            "--outdir",
        ])
        .arg(out_dir)
        .arg(input)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动 LibreOffice 转换失败：{e}"))?;
    wait_with_timeout(child)?;
    let produced = out_dir.join("input.pdf");
    if !produced.is_file() {
        return Err("LibreOffice 转换失败".to_string());
    }
    Ok(produced)
}

/// 把 .docx 交给本机 Word 或 LibreOffice 无界面转成 PDF，返回 PDF 字节。
/// 本机没有可用转换器时返回错误，由前端退回 docx-preview 渲染。
#[tauri::command(async)]
pub fn docx_to_pdf(data_base64: String) -> Result<Response, String> {
    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("Word 数据解码失败：{e}"))?;

    let dir = std::env::temp_dir().join(format!("zhiti-docx-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| format!("创建临时目录失败：{e}"))?;
    let input = dir.join("input.docx");
    let output = dir.join("input.pdf");

    let result = (|| {
        fs::write(&input, &bytes).map_err(|e| format!("写入临时文件失败：{e}"))?;
        if find_word().is_some() && convert_with_word(&input, &output).is_ok() {
            return fs::read(&output).map_err(|e| format!("读取转换结果失败：{e}"));
        }
        if let Some(soffice) = find_soffice() {
            let produced = convert_with_soffice(&soffice, &input, &dir)?;
            return fs::read(produced).map_err(|e| format!("读取转换结果失败：{e}"));
        }
        Err("本机未安装 Word 或 LibreOffice".to_string())
    })();

    let _ = fs::remove_dir_all(&dir);
    Ok(Response::new(result?))
}
