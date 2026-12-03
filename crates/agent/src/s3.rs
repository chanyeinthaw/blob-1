//! Minimal S3-compatible client signed with AWS Signature Version 4. Works
//! with AWS S3, Cloudflare R2, Backblaze B2, MinIO, Wasabi, Tigris, and
//! Garage — no SDK, just reqwest + hand-rolled HMAC-SHA256.

use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

#[derive(Debug, Clone)]
pub struct S3Config {
    /// Base URL, e.g. `https://s3.us-east-1.amazonaws.com` or
    /// `http://localhost:9000`. May carry a path prefix.
    pub endpoint: String,
    /// Signing region; blank defaults to `auto` (R2, Tigris).
    pub region: String,
    pub bucket: String,
    /// Key prefix all operations are scoped to (may be empty).
    pub prefix: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    /// `true` → `endpoint/bucket/key`; `false` → `bucket.endpoint/key`.
    pub path_style: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct S3Object {
    pub key: String,
    pub size: u64,
    pub last_modified: Option<String>,
}

/// Normalizes a logical key prefix for listing: no leading or trailing
/// slashes in configuration, but exactly one trailing slash when non-empty.
/// This makes test/list/prune operations agree even when config input varies.
pub(crate) fn normalize_prefix(prefix: &str) -> String {
    let prefix = prefix.trim_matches('/');
    if prefix.is_empty() {
        String::new()
    } else {
        format!("{prefix}/")
    }
}

pub struct S3Client {
    http: reqwest::Client,
    config: S3Config,
}

/// Where a request goes: the URL reqwest fetches, the `host` header value
/// that was signed, and the canonical URI used in the signature.
struct Target {
    url: String,
    host: String,
    path: String,
}

impl S3Client {
    /// Builds a client, validating the endpoint is a plain http(s) URL and
    /// the bucket is non-empty.
    pub fn new(mut config: S3Config) -> Result<Self, String> {
        let endpoint = url::Url::parse(config.endpoint.trim())
            .map_err(|e| format!("invalid S3 endpoint {:?}: {e}", config.endpoint))?;
        if !matches!(endpoint.scheme(), "http" | "https") {
            return Err(format!(
                "S3 endpoint must be an http(s) URL, got {:?}",
                config.endpoint
            ));
        }
        if endpoint.host_str().is_none()
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
        {
            return Err(format!(
                "S3 endpoint {:?} must be a bare http(s)://host[:port][/path] URL",
                config.endpoint
            ));
        }
        if config.bucket.trim().is_empty() {
            return Err("S3 bucket must not be empty".into());
        }
        if config.region.trim().is_empty() {
            config.region = "auto".into();
        }
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(300))
            .build()
            .map_err(|e| format!("cannot build HTTP client: {e}"))?;
        Ok(Self { http, config })
    }

    /// Connectivity check: ListObjectsV2 with `max-keys=1` scoped to the
    /// configured prefix, so prefix-limited credentials still pass. The body
    /// must really be a ListBucketResult — a proxy or captive-portal login
    /// page can otherwise masquerade as a healthy bucket.
    pub async fn test_connection(&self) -> Result<(), String> {
        let query = [
            ("list-type".to_owned(), "2".to_owned()),
            ("prefix".to_owned(), normalize_prefix(&self.config.prefix)),
            ("max-keys".to_owned(), "1".to_owned()),
        ];
        let body = self.send("GET", "", &query, Vec::new(), None).await?;
        let xml = String::from_utf8(body)
            .map_err(|_| "S3 connection test returned invalid UTF-8".to_owned())?;
        parse_list_bucket_result(&xml).map(|_| ())
    }

    pub async fn put_object(
        &self,
        key: &str,
        body: Vec<u8>,
        content_type: &str,
    ) -> Result<(), String> {
        self.send("PUT", key, &[], body, Some(content_type))
            .await
            .map(|_| ())
    }

    pub async fn get_object(&self, key: &str) -> Result<Vec<u8>, String> {
        self.send("GET", key, &[], Vec::new(), None).await
    }

    /// Lists every object under `prefix`, following ListObjectsV2 pagination.
    pub async fn list_objects(&self, prefix: &str) -> Result<Vec<S3Object>, String> {
        let mut objects = Vec::new();
        let mut token: Option<String> = None;
        loop {
            let mut query = vec![
                ("list-type".to_owned(), "2".to_owned()),
                ("prefix".to_owned(), prefix.to_owned()),
                ("max-keys".to_owned(), "1000".to_owned()),
            ];
            if let Some(token) = token.take() {
                query.push(("continuation-token".to_owned(), token));
            }
            let body = self.send("GET", "", &query, Vec::new(), None).await?;
            let xml = String::from_utf8(body)
                .map_err(|_| "S3 ListObjectsV2 returned invalid UTF-8".to_owned())?;
            let (mut page, truncated, next) = parse_list_bucket_result(&xml)?;
            objects.append(&mut page);
            if !truncated {
                return Ok(objects);
            }
            token = next;
            if token.is_none() {
                return Err(
                    "S3 ListObjectsV2 is truncated but returned no continuation token".into(),
                );
            }
        }
    }

    pub async fn delete_object(&self, key: &str) -> Result<(), String> {
        self.send("DELETE", key, &[], Vec::new(), None)
            .await
            .map(|_| ())
    }

    /// Signs and sends one request; returns the response body on 2xx.
    async fn send(
        &self,
        method: &str,
        key: &str,
        query: &[(String, String)],
        body: Vec<u8>,
        content_type: Option<&str>,
    ) -> Result<Vec<u8>, String> {
        let target = self.target(key)?;
        let canonical_query = canonical_query(query);
        let url = if canonical_query.is_empty() {
            target.url
        } else {
            format!("{}?{canonical_query}", target.url)
        };
        let (amz_date, _) = amz_timestamp();
        let payload_hash = hex::encode(Sha256::digest(&body));
        let signed_headers = [
            ("host".to_owned(), target.host.clone()),
            ("x-amz-content-sha256".to_owned(), payload_hash.clone()),
            ("x-amz-date".to_owned(), amz_date.clone()),
        ];
        let authorization = sign_v4(
            method,
            &target.path,
            &canonical_query,
            &signed_headers,
            &payload_hash,
            &self.config.region,
            "s3",
            &self.config.access_key_id,
            &self.config.secret_access_key,
            &amz_date,
        );
        let verb = method
            .parse::<reqwest::Method>()
            .map_err(|_| format!("bad HTTP method {method}"))?;
        let mut request = self
            .http
            .request(verb, &url)
            .header("x-amz-date", &amz_date)
            .header("x-amz-content-sha256", &payload_hash)
            .header("authorization", authorization);
        if let Some(content_type) = content_type {
            request = request.header("content-type", content_type);
        }
        let response = request
            .body(body)
            .send()
            .await
            .map_err(|e| format!("S3 {method} request failed: {e}"))?;
        let status = response.status();
        let bytes = response
            .bytes()
            .await
            .map_err(|e| format!("S3 {method} response read failed: {e}"))?;
        if !status.is_success() {
            let snippet: String = String::from_utf8_lossy(&bytes).chars().take(500).collect();
            let what = if key.is_empty() {
                "bucket".to_owned()
            } else {
                format!("'{key}'")
            };
            return Err(format!(
                "S3 {method} {what} failed: HTTP {status}: {snippet}"
            ));
        }
        Ok(bytes.to_vec())
    }

    /// URL parts for `key`: virtual-hosted style puts the bucket in the host,
    /// path style keeps `endpoint/bucket/key`. The endpoint's own path prefix
    /// is preserved in both styles.
    fn target(&self, key: &str) -> Result<Target, String> {
        let endpoint = url::Url::parse(&self.config.endpoint)
            .map_err(|e| format!("invalid S3 endpoint: {e}"))?;
        let host_port = match endpoint.port() {
            Some(port) => format!("{}:{port}", endpoint.host_str().unwrap_or_default()),
            None => endpoint.host_str().unwrap_or_default().to_owned(),
        };
        let base = endpoint.path().trim_end_matches('/');
        let encoded = encode_path(key);
        let (host, path) = if self.config.path_style {
            (
                host_port,
                format!("{base}/{}/{encoded}", self.config.bucket),
            )
        } else {
            (
                format!("{}.{host_port}", self.config.bucket),
                format!("{base}/{encoded}"),
            )
        };
        Ok(Target {
            url: format!("{}://{host}{path}", endpoint.scheme()),
            host,
            path,
        })
    }
}

/// AWS SigV4 `Authorization` header value. `headers` are the (lowercase
/// name, value) pairs to sign — S3 adds `x-amz-content-sha256`, other
/// services may sign a different set. `payload_hash` is the hex SHA-256 of
/// the request body, which is always the canonical request's last line.
#[allow(clippy::too_many_arguments)]
fn sign_v4(
    method: &str,
    canonical_uri: &str,
    canonical_query: &str,
    headers: &[(String, String)],
    payload_hash: &str,
    region: &str,
    service: &str,
    access_key_id: &str,
    secret_access_key: &str,
    amz_date: &str,
) -> String {
    let mut headers = headers.to_vec();
    headers.sort_by(|a, b| a.0.cmp(&b.0));
    let canonical_headers: String = headers
        .iter()
        .map(|(name, value)| format!("{name}:{}\n", normalize_header_value(value)))
        .collect();
    let signed_headers = headers
        .iter()
        .map(|(name, _)| name.as_str())
        .collect::<Vec<_>>()
        .join(";");
    let canonical_request = format!(
        "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
    );
    let date = &amz_date[..8];
    let scope = format!("{date}/{region}/{service}/aws4_request");
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
        hex::encode(Sha256::digest(canonical_request.as_bytes()))
    );
    let k_date = hmac_sha256(
        format!("AWS4{secret_access_key}").as_bytes(),
        date.as_bytes(),
    );
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));
    format!(
        "AWS4-HMAC-SHA256 Credential={access_key_id}/{scope}, SignedHeaders={signed_headers}, Signature={signature}"
    )
}

/// RFC 2104 HMAC-SHA256 over `sha2` (no hmac crate needed).
fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    let mut block_key = [0u8; 64];
    if key.len() > 64 {
        block_key[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block_key[..key.len()].copy_from_slice(key);
    }
    let inner = Sha256::new()
        .chain_update(block_key.map(|b| b ^ 0x36))
        .chain_update(message)
        .finalize();
    let outer = Sha256::new()
        .chain_update(block_key.map(|b| b ^ 0x5c))
        .chain_update(inner)
        .finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&outer);
    out
}

/// ("YYYYMMDDTHHMMSSZ", "YYYYMMDD") in UTC, from the system clock.
pub(crate) fn amz_timestamp() -> (String, String) {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let (year, month, day) = civil_from_days((secs / 86_400) as i64);
    let day_secs = secs % 86_400;
    let date = format!("{year:04}{month:02}{day:02}");
    let basic = format!(
        "{date}T{:02}{:02}{:02}Z",
        day_secs / 3600,
        (day_secs % 3600) / 60,
        day_secs % 60
    );
    (basic, date)
}

/// Days since 1970-01-01 → (year, month, day); Howard Hinnant's algorithm.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (
        if month <= 2 { year + 1 } else { year },
        month as u32,
        day as u32,
    )
}

const HEX: &[u8; 16] = b"0123456789ABCDEF";

/// Percent-encodes everything outside the AWS-unreserved set; `/` survives
/// only in paths.
fn encode(s: &str, keep_slash: bool) -> String {
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            b'/' if keep_slash => out.push('/'),
            _ => {
                out.push('%');
                out.push(HEX[(b >> 4) as usize] as char);
                out.push(HEX[(b & 0x0f) as usize] as char);
            }
        }
    }
    out
}

fn encode_path(s: &str) -> String {
    encode(s, true)
}

fn encode_component(s: &str) -> String {
    encode(s, false)
}

/// AWS canonical query string: parameters URI-encoded, sorted by encoded
/// name then encoded value, joined with `&`.
fn canonical_query(query: &[(String, String)]) -> String {
    let mut pairs: Vec<(String, String)> = query
        .iter()
        .map(|(name, value)| (encode_component(name), encode_component(value)))
        .collect();
    pairs.sort();
    pairs
        .iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("&")
}

/// Trims and collapses whitespace runs, per the SigV4 header rules.
fn normalize_header_value(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Parses a ListObjectsV2 response after verifying the root element. This
/// rejects HTML/JSON error or login pages that happen to return HTTP 2xx.
fn parse_list_bucket_result(xml: &str) -> Result<(Vec<S3Object>, bool, Option<String>), String> {
    let mut root = xml.trim_start();
    if root.starts_with("<?xml") {
        let Some(end) = root.find("?>") else {
            return Err("S3 response is not a ListBucketResult XML document".into());
        };
        root = root[end + 2..].trim_start();
    }
    let valid_root = root
        .strip_prefix("<ListBucketResult")
        .is_some_and(|rest| rest.starts_with('>') || rest.starts_with(char::is_whitespace));
    if !valid_root || !xml.contains("</ListBucketResult>") {
        return Err("S3 response is not a ListBucketResult XML document".into());
    }
    parse_list_objects(xml)
}

/// Parses a ListObjectsV2 response into objects plus pagination state.
fn parse_list_objects(xml: &str) -> Result<(Vec<S3Object>, bool, Option<String>), String> {
    let mut objects = Vec::new();
    for block in xml_elements(xml, "Contents") {
        let key = xml_text(block, "Key")
            .map(xml_unescape)
            .ok_or("S3 object entry is missing <Key>")?;
        let size = xml_text(block, "Size")
            .and_then(|s| s.trim().parse::<u64>().ok())
            .ok_or("S3 object entry has an invalid <Size>")?;
        let last_modified = xml_text(block, "LastModified").map(xml_unescape);
        objects.push(S3Object {
            key,
            size,
            last_modified,
        });
    }
    let truncated = xml_text(xml, "IsTruncated")
        .map(|t| t.trim() == "true")
        .unwrap_or(false);
    let next = xml_text(xml, "NextContinuationToken").map(xml_unescape);
    Ok((objects, truncated, next))
}

/// Inner text of every `<tag>...</tag>` element (elements do not nest).
fn xml_elements<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut out = Vec::new();
    let mut offset = 0;
    while let Some(found) = xml[offset..].find(&open) {
        let start = offset + found + open.len();
        match xml[start..].find(&close) {
            Some(end) => {
                out.push(&xml[start..start + end]);
                offset = start + end + close.len();
            }
            None => break,
        }
    }
    out
}

/// Text between `<tag>` and `</tag>`, or None when absent.
fn xml_text<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    xml_elements(xml, tag).into_iter().next()
}

/// Decodes the five predefined XML entities plus numeric character refs.
fn xml_unescape(text: &str) -> String {
    if !text.contains('&') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let after = &rest[pos + 1..];
        match after.find(';') {
            Some(end) => {
                let entity = &after[..end];
                let decoded = match entity {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    _ => entity
                        .strip_prefix("#x")
                        .or_else(|| entity.strip_prefix("#X"))
                        .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                        .or_else(|| {
                            entity
                                .strip_prefix('#')
                                .and_then(|dec| dec.parse::<u32>().ok())
                        })
                        .and_then(char::from_u32),
                };
                match decoded {
                    Some(c) => out.push(c),
                    None => {
                        out.push('&');
                        out.push_str(entity);
                        out.push(';');
                    }
                }
                rest = &after[end + 1..];
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(path_style: bool) -> S3Config {
        S3Config {
            endpoint: "https://objects.example.com".into(),
            region: "us-east-1".into(),
            bucket: "mybucket".into(),
            prefix: String::new(),
            access_key_id: "AKIDEXAMPLE".into(),
            secret_access_key: "secret".into(),
            path_style,
        }
    }

    #[test]
    fn hmac_sha256_matches_rfc4231() {
        // RFC 4231 test case 1.
        let mac = hmac_sha256(&[0x0b; 20], b"Hi There");
        assert_eq!(
            hex::encode(mac),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
        // RFC 4231 test case 2.
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            hex::encode(mac),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn sigv4_authorization_known_answer() {
        // AWS docs "signature version 4 signing process" example (iam).
        let headers = vec![
            (
                "content-type".to_owned(),
                "application/x-www-form-urlencoded; charset=utf-8".to_owned(),
            ),
            ("host".to_owned(), "iam.amazonaws.com".to_owned()),
            ("x-amz-date".to_owned(), "20150830T123600Z".to_owned()),
        ];
        let auth = sign_v4(
            "GET",
            "/",
            "Action=ListUsers&Version=2010-05-08",
            &headers,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            "us-east-1",
            "iam",
            "AKIDEXAMPLE",
            "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
            "20150830T123600Z",
        );
        assert!(auth.contains("Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request"));
        assert!(auth.contains("SignedHeaders=content-type;host;x-amz-date"));
        assert!(auth.contains(
            "Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7"
        ));
    }

    #[test]
    fn canonical_query_sorts_encoded_pairs() {
        let query = vec![
            ("prefix".to_owned(), "a/b c".to_owned()),
            ("list-type".to_owned(), "2".to_owned()),
            ("max-keys".to_owned(), "1".to_owned()),
        ];
        assert_eq!(
            canonical_query(&query),
            "list-type=2&max-keys=1&prefix=a%2Fb%20c"
        );
    }

    #[test]
    fn parses_list_objects_v2_with_entities_and_token() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
<Name>mybucket</Name><Prefix>backups/</Prefix><KeyCount>3</KeyCount><MaxKeys>1000</MaxKeys>
<IsTruncated>true</IsTruncated>
<NextContinuationToken>tok&amp;en=1&lt;x&gt;</NextContinuationToken>
<Contents><Key>backups/a&amp;b.tar.gz.enc</Key><LastModified>2026-01-02T03:04:05.000Z</LastModified><ETag>&quot;abc&quot;</ETag><Size>123</Size><StorageClass>STANDARD</StorageClass></Contents>
<Contents><Key>backups/plain</Key><Size>7</Size></Contents>
<Contents><Key>weird &lt;tag&gt; &#65;&#x42;</Key><LastModified>2026-01-03T00:00:00.000Z</LastModified><Size>9</Size></Contents>
</ListBucketResult>"#;
        let (objects, truncated, next) = parse_list_objects(xml).unwrap();
        assert!(truncated);
        assert_eq!(next.as_deref(), Some("tok&en=1<x>"));
        assert_eq!(objects.len(), 3);
        assert_eq!(objects[0].key, "backups/a&b.tar.gz.enc");
        assert_eq!(objects[0].size, 123);
        assert_eq!(
            objects[0].last_modified.as_deref(),
            Some("2026-01-02T03:04:05.000Z")
        );
        assert_eq!(objects[1].key, "backups/plain");
        assert_eq!(objects[1].last_modified, None);
        assert_eq!(objects[2].key, "weird <tag> AB");
    }

    #[test]
    fn normalize_prefix_adds_exactly_one_trailing_slash() {
        assert_eq!(normalize_prefix(""), "");
        assert_eq!(normalize_prefix("/"), "");
        assert_eq!(normalize_prefix("backups"), "backups/");
        assert_eq!(normalize_prefix("/backups/"), "backups/");
        assert_eq!(normalize_prefix("//nested/backups//"), "nested/backups/");
    }

    #[test]
    fn list_bucket_validation_rejects_html_and_accepts_s3_xml() {
        assert!(parse_list_bucket_result("<html><body>login</body></html>").is_err());
        assert!(parse_list_bucket_result("{\"ok\":true}").is_err());
        let xml = r#"<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>false</IsTruncated></ListBucketResult>"#;
        let (objects, truncated, next) = parse_list_bucket_result(xml).unwrap();
        assert!(objects.is_empty());
        assert!(!truncated);
        assert_eq!(next, None);
    }

    #[test]
    fn target_supports_path_and_virtual_host_styles() {
        let path_style = S3Client::new(config(true)).unwrap();
        let target = path_style.target("dir/my file.txt").unwrap();
        assert_eq!(target.host, "objects.example.com");
        assert_eq!(target.path, "/mybucket/dir/my%20file.txt");
        assert_eq!(
            target.url,
            "https://objects.example.com/mybucket/dir/my%20file.txt"
        );

        let mut virtual_cfg = config(false);
        virtual_cfg.endpoint = "http://localhost:9000/base".into();
        let vhost = S3Client::new(virtual_cfg).unwrap();
        let target = vhost.target("dir/my file.txt").unwrap();
        assert_eq!(target.host, "mybucket.localhost:9000");
        assert_eq!(target.path, "/base/dir/my%20file.txt");
        assert_eq!(
            target.url,
            "http://mybucket.localhost:9000/base/dir/my%20file.txt"
        );

        // Bucket-level operations keep a trailing slash / bare path.
        let target = path_style.target("").unwrap();
        assert_eq!(target.path, "/mybucket/");
        let target = vhost.target("").unwrap();
        assert_eq!(target.path, "/base/");
    }

    #[test]
    fn new_validates_config() {
        let mut bad = config(true);
        bad.endpoint = "not a url".into();
        assert!(S3Client::new(bad).is_err());
        let mut bad = config(true);
        bad.endpoint = "ftp://objects.example.com".into();
        assert!(S3Client::new(bad).is_err());
        let mut bad = config(true);
        bad.bucket = "  ".into();
        assert!(S3Client::new(bad).is_err());
        // Blank region defaults to "auto".
        let mut cfg = config(true);
        cfg.region = " ".into();
        assert_eq!(S3Client::new(cfg).unwrap().config.region, "auto");
    }
}
