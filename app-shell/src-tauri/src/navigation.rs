//! Which pages the main window may load (security review F-05).
//!
//! A link in rendered content, such as Markdown from the local language model, would otherwise
//! navigate the app window to any web page, with no address bar to show that the user has left
//! the app. Only the bundled app's own origin may load, plus the dev server in debug builds.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, Url};

/// True for the bundled app: `tauri://localhost` (macOS, Linux) or `http(s)://tauri.localhost`
/// (Windows), and the exact origin of `dev_server` when one is given.
pub fn is_app_url(url: &Url, dev_server: Option<&Url>) -> bool {
    let bundled_host = match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        _ => false,
    };
    let bundled = bundled_host && url.port().is_none() && url.username().is_empty() && url.password().is_none();
    bundled || dev_server.is_some_and(|dev| same_origin(url, dev))
}

fn same_origin(a: &Url, b: &Url) -> bool {
    matches!(a.scheme(), "http" | "https")
        && a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
        && a.username().is_empty()
        && a.password().is_none()
}

/// A plugin that cancels every navigation of a web view to a page outside the app.
pub fn guard<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("navigation-guard")
        .on_navigation(|webview, url| {
            let dev_server = if cfg!(debug_assertions) { webview.config().build.dev_url.clone() } else { None };
            let allowed = is_app_url(url, dev_server.as_ref());
            if !allowed {
                eprintln!("MoleculeForge: blocked navigation to {}", url.origin().ascii_serialization());
            }
            allowed
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::is_app_url;
    use tauri::Url;

    fn allowed(url: &str) -> bool {
        is_app_url(&Url::parse(url).unwrap(), None)
    }

    #[test]
    fn the_bundled_app_may_load() {
        assert!(allowed("tauri://localhost/index.html"));
        assert!(allowed("tauri://localhost/"));
        assert!(allowed("http://tauri.localhost/"));
        assert!(allowed("https://tauri.localhost/assets/index-abc123.js"));
    }

    // F-05 regression: links to other pages are refused, including look-alike URLs.
    #[test]
    fn other_pages_are_refused() {
        for url in [
            "https://evil.example/login",
            "http://evil.example/",
            "http://tauri.localhost.evil.example/",
            "http://tauri.localhost@evil.example/",
            "http://evil.example@tauri.localhost/",
            "http://user:pass@tauri.localhost/",
            "http://tauri.localhost:8080/",
            "tauri://evil/",
            "tauri://localhost:1234/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "about:blank",
            "blob:https://evil.example/0b8a",
            "http://127.0.0.1:5173/",
        ] {
            assert!(!allowed(url), "{url} must be refused");
        }
    }

    #[test]
    fn the_dev_server_is_allowed_only_when_configured() {
        let dev = Url::parse("http://127.0.0.1:5173").unwrap();
        let check = |url: &str| is_app_url(&Url::parse(url).unwrap(), Some(&dev));
        assert!(check("http://127.0.0.1:5173/"));
        assert!(check("http://127.0.0.1:5173/src/main.tsx"));
        assert!(!check("http://127.0.0.1:5174/"));
        assert!(!check("http://localhost:5173/"));
        assert!(!check("https://127.0.0.1:5173/"));
        assert!(!check("http://x@127.0.0.1:5173/"));
        assert!(check("tauri://localhost/index.html"), "the bundled app stays allowed");
    }
}
