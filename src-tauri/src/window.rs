//! 主窗口启动尺寸适配。
//!
//! `tauri.conf.json` 里的宽高是窗口**内容区**的逻辑像素，也是设计基准。不同机器的
//! 缩放比例与任务栏高度差异很大（例如 1080p + 125% 缩放时可用高度只剩 824 逻辑像素），
//! 直接套用设计尺寸会让窗口底部被任务栏挡住。这里在窗口显示前按当前显示器的
//! **工作区**（已排除任务栏）收敛尺寸并居中，保证整窗可见。

use tauri::{LogicalSize, WebviewWindow};

/// 设计基准尺寸（逻辑像素），与 `tauri.conf.json` 的 `width` / `height` 保持一致。
const DESIGN_WIDTH: f64 = 1440.0;
const DESIGN_HEIGHT: f64 = 920.0;
/// 整窗与工作区之间预留的空白（逻辑像素）。
const EDGE_MARGIN: f64 = 16.0;
/// 内容区下限（逻辑像素），与 `tauri.conf.json` 的 `minWidth` / `minHeight` 对应。
const MIN_WIDTH: f64 = 1080.0;
const MIN_HEIGHT: f64 = 640.0;

#[derive(Debug, Clone, Copy, PartialEq)]
struct Size {
    width: f64,
    height: f64,
}

impl Size {
    const fn new(width: f64, height: f64) -> Self {
        Self { width, height }
    }
}

/// 按可用工作区与窗口边框计算内容区尺寸（均为逻辑像素）。
///
/// `frame` 是「外框 - 内容区」，先扣掉它再扣留白，这样预留的空白是相对整窗计算的，
/// 不会出现内容区刚好放下、窗口边框却压到任务栏的情况。
fn fit_window_size(work_area: Size, frame: Size) -> Size {
    let max_width = (work_area.width - frame.width - EDGE_MARGIN * 2.0).max(0.0);
    let max_height = (work_area.height - frame.height - EDGE_MARGIN * 2.0).max(0.0);

    // 先向工作区收敛，再保证不低于最小尺寸；工作区本身放不下最小尺寸时以工作区为准。
    let width = DESIGN_WIDTH.min(max_width).max(MIN_WIDTH.min(max_width));
    let height = DESIGN_HEIGHT
        .min(max_height)
        .max(MIN_HEIGHT.min(max_height));

    Size::new(width.round(), height.round())
}

/// 调整主窗口尺寸并显示。
///
/// 任何尺寸计算失败都不会阻止窗口显示，避免因为显示器查询异常导致应用“打不开”。
pub fn fit_and_show(window: &WebviewWindow) {
    let _ = fit(window);
    let _ = window.show();
    let _ = window.set_focus();
}

fn fit(window: &WebviewWindow) -> tauri::Result<()> {
    let monitor = match window.current_monitor()? {
        Some(monitor) => Some(monitor),
        None => window.primary_monitor()?,
    };

    if let Some(monitor) = monitor {
        let scale = monitor.scale_factor();
        if scale > 0.0 {
            let area = monitor.work_area().size;
            if area.width > 0 && area.height > 0 {
                let inner = window.inner_size()?;
                let outer = window.outer_size()?;
                let frame = Size::new(
                    outer.width.saturating_sub(inner.width) as f64 / scale,
                    outer.height.saturating_sub(inner.height) as f64 / scale,
                );
                let work_area = Size::new(area.width as f64 / scale, area.height as f64 / scale);
                let fitted = fit_window_size(work_area, frame);
                if fitted.width > 0.0 && fitted.height > 0.0 {
                    window.set_size(LogicalSize::new(fitted.width, fitted.height))?;
                }
            }
        }
    }

    // 居中基于工作区而不是整块屏幕，任务栏不会被算进可用区域。
    window.center()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame() -> Size {
        // Windows 125% 缩放下常见的标题栏 + 边框厚度。
        Size::new(16.0, 40.0)
    }

    #[test]
    fn keeps_design_size_when_screen_is_large_enough() {
        let fitted = fit_window_size(Size::new(2560.0, 1400.0), frame());
        assert_eq!(fitted, Size::new(DESIGN_WIDTH, DESIGN_HEIGHT));
    }

    #[test]
    fn shrinks_to_fit_1080p_at_125_percent() {
        // 1920x1080、125% 缩放、任务栏 50px：工作区约 1536x824 逻辑像素。
        let fitted = fit_window_size(Size::new(1536.0, 824.0), frame());
        assert_eq!(fitted, Size::new(1440.0, 752.0));
        // 整窗（内容区 + 边框 + 上下留白）不超过工作区。
        assert!(fitted.height + frame().height + EDGE_MARGIN * 2.0 <= 824.0);
    }

    #[test]
    fn keeps_minimum_size_when_there_is_room() {
        let fitted = fit_window_size(Size::new(1100.0, 700.0), frame());
        assert_eq!(fitted, Size::new(1052.0, 628.0));
    }

    #[test]
    fn never_exceeds_a_tiny_work_area() {
        let fitted = fit_window_size(Size::new(800.0, 600.0), frame());
        assert_eq!(fitted, Size::new(752.0, 528.0));
    }

    #[test]
    fn config_window_matches_design_and_minimums() {
        let raw = include_str!("../tauri.conf.json");
        let config: serde_json::Value = serde_json::from_str(raw).unwrap();
        let window = &config["app"]["windows"][0];

        assert_eq!(window["width"].as_f64(), Some(DESIGN_WIDTH));
        assert_eq!(window["height"].as_f64(), Some(DESIGN_HEIGHT));
        assert_eq!(window["minWidth"].as_f64(), Some(MIN_WIDTH));
        assert_eq!(window["minHeight"].as_f64(), Some(MIN_HEIGHT));
        // 启动时先隐藏，尺寸调整完再显示，避免窗口先以错误尺寸闪一下。
        assert_eq!(window["visible"].as_bool(), Some(false));
    }
}
