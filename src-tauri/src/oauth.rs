use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rand::RngCore;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

pub const OAUTH_REDIRECT_PORT: u16 = 8765;
pub const OAUTH_REDIRECT_URI: &str = "http://127.0.0.1:8765/callback";

#[allow(dead_code)]
pub struct PkcePair {
    pub verifier: String,
    pub challenge: String,
    pub state: String,
}

impl PkcePair {
    pub fn generate() -> Self {
        let mut verifier_bytes = [0u8; 32];
        let mut state_bytes = [0u8; 16];
        let mut rng = rand::rng();
        rng.fill_bytes(&mut verifier_bytes);
        rng.fill_bytes(&mut state_bytes);

        let verifier = URL_SAFE_NO_PAD.encode(verifier_bytes);
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let state = URL_SAFE_NO_PAD.encode(state_bytes);
        Self {
            verifier,
            challenge,
            state,
        }
    }
}

fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Opens `authorize_url` in the system browser and waits for the OAuth callback
/// on `http://127.0.0.1:8765/callback`, returning the `code` query parameter.
pub async fn run_browser_oauth_flow(authorize_url: &str, expected_state: &str) -> Result<String> {
    let listener = TcpListener::bind(("127.0.0.1", OAUTH_REDIRECT_PORT))
        .await
        .with_context(|| {
            format!("failed to bind OAuth callback server on 127.0.0.1:{OAUTH_REDIRECT_PORT}")
        })?;

    open::that(authorize_url).context("failed to launch system browser for OAuth")?;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(180);

    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            bail!("timed out waiting for OAuth callback (3 minutes)");
        }

        let (mut stream, _) = tokio::time::timeout(remaining, listener.accept())
            .await
            .context("timed out waiting for OAuth callback (3 minutes)")??;

        let mut buf = vec![0u8; 8192];
        let n = match tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf)).await {
            Ok(Ok(n)) if n > 0 => n,
            _ => {
                // Ignore browser preconnects or empty probes
                continue;
            }
        };
        let req = String::from_utf8_lossy(&buf[..n]);
        let request_line = req.lines().next().unwrap_or("");
        let path = request_line.split_whitespace().nth(1).unwrap_or("");
        let (route, query) = path.split_once('?').unwrap_or((path, ""));

        // Ignore non-callback requests such as /favicon.ico
        if route != "/callback" && route != "/callback/" {
            let not_found =
                "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(not_found.as_bytes()).await;
            let _ = stream.shutdown().await;
            continue;
        }

        let mut code: Option<String> = None;
        let mut state: Option<String> = None;
        let mut error: Option<String> = None;

        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                let decoded = urlencoding::decode(v).unwrap_or_default().into_owned();
                match k {
                    "code" => code = Some(decoded),
                    "state" => state = Some(decoded),
                    "error" => error = Some(decoded),
                    _ => {}
                }
            }
        }

        let state_valid = state.as_deref() == Some(expected_state);
        let (status_line, html_body) = if let Some(ref err) = error {
            let safe_err = escape_html(err);
            (
                "HTTP/1.1 400 Bad Request",
                format!(
                    "<!doctype html><html><body style='font-family:system-ui;background:#000;color:#ededed;display:grid;place-items:center;height:100vh;margin:0'><div style='border:1px solid #262626;padding:32px;border-radius:12px;max-width:420px;background:#0a0a0a'><h2 style='margin:0 0 8px'>Authorization failed</h2><p style='color:#888;margin:0'>Provider returned error: {safe_err}. You can close this tab.</p></div></body></html>"
                ),
            )
        } else if !state_valid {
            (
                "HTTP/1.1 400 Bad Request",
                "<!doctype html><html><body style='font-family:system-ui;background:#000;color:#ededed;display:grid;place-items:center;height:100vh;margin:0'><div style='border:1px solid #262626;padding:32px;border-radius:12px;max-width:420px;background:#0a0a0a'><h2 style='margin:0 0 8px'>Authorization failed</h2><p style='color:#888;margin:0'>Invalid or missing OAuth state parameter. Please retry from Courier.</p></div></body></html>".to_string(),
            )
        } else if code.is_some() {
            (
                "HTTP/1.1 200 OK",
                "<!doctype html><html><body style='font-family:system-ui;background:#000;color:#ededed;display:grid;place-items:center;height:100vh;margin:0'><div style='border:1px solid #262626;padding:32px;border-radius:12px;max-width:420px;background:#0a0a0a'><h2 style='margin:0 0 8px'>Courier connected</h2><p style='color:#888;margin:0'>Authorization succeeded. You can close this tab and return to Courier.</p></div></body></html>".to_string(),
            )
        } else {
            (
                "HTTP/1.1 400 Bad Request",
                "<!doctype html><html><body style='font-family:system-ui;background:#000;color:#ededed;display:grid;place-items:center;height:100vh;margin:0'><div style='border:1px solid #262626;padding:32px;border-radius:12px;max-width:420px;background:#0a0a0a'><h2 style='margin:0 0 8px'>Missing authorization code</h2><p style='color:#888;margin:0'>No code was returned in the callback.</p></div></body></html>".to_string(),
            )
        };

        let response = format!(
            "{status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html_body}",
            html_body.len()
        );
        let _ = stream.write_all(response.as_bytes()).await;
        let _ = stream.shutdown().await;

        if let Some(err) = error {
            bail!("OAuth authorization denied: {err}");
        }
        if !state_valid {
            bail!("OAuth state missing or mismatched (possible CSRF); please retry");
        }

        return code.ok_or_else(|| anyhow!("OAuth callback did not contain a code parameter"));
    }
}
