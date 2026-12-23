//! Web push: the server's identity (RFC 8292) and encryption for one browser (RFC 8291).

use crate::{ERR_CRYPTO, Failure, Reply, reply, slice};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes128Gcm, Nonce};
use hkdf::Hkdf;
use p256::ecdh::EphemeralSecret;
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use p256::elliptic_curve::rand_core::{OsRng, RngCore};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::pkcs8::{DecodePrivateKey, EncodePrivateKey};
use p256::{PublicKey, SecretKey};
use sha2::Sha256;

fn bad(_: impl std::fmt::Debug) -> Failure {
    Failure::new(ERR_CRYPTO, "invalid push key")
}

/// A new key pair: the 65-byte public key, then the private key as PKCS #8.
#[unsafe(no_mangle)]
pub extern "C" fn blob_push_keys() -> u64 {
    reply(|| {
        let secret = SecretKey::random(&mut OsRng);
        let mut out = secret.public_key().to_encoded_point(false).as_bytes().to_vec();
        out.extend_from_slice(secret.to_pkcs8_der().map_err(bad)?.as_bytes());
        Ok(out)
    })
}

/// An ES256 signature with a PKCS #8 key.
///
/// # Safety
/// Both pointers must be readable for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_push_sign(key: *const u8, key_len: usize, text: *const u8, text_len: usize) -> u64 {
    let (key, text) = unsafe { (slice(key, key_len), slice(text, text_len)) };
    reply(|| {
        let signature: Signature = SigningKey::from_pkcs8_der(key).map_err(bad)?.sign(text);
        Ok(signature.to_bytes().to_vec())
    })
}

fn expand<const N: usize>(salt: &[u8], secret: &[u8], info: &[u8]) -> Result<[u8; N], Failure> {
    let mut out = [0; N];
    Hkdf::<Sha256>::new(Some(salt), secret).expand(info, &mut out).map_err(bad)?;
    Ok(out)
}

fn encrypt(browser: &[u8], auth: &[u8], text: &[u8]) -> Reply {
    let receiver = PublicKey::from_sec1_bytes(browser).map_err(bad)?;
    let secret = EphemeralSecret::random(&mut OsRng);
    let sender = secret.public_key().to_encoded_point(false);
    let shared = secret.diffie_hellman(&receiver);
    let info = [b"WebPush: info\0", browser, sender.as_bytes()].concat();
    let key: [u8; 32] = expand(auth, shared.raw_secret_bytes(), &info)?;
    let mut salt = [0; 16];
    OsRng.fill_bytes(&mut salt);
    let content: [u8; 16] = expand(&salt, &key, b"Content-Encoding: aes128gcm\0")?;
    let nonce: [u8; 12] = expand(&salt, &key, b"Content-Encoding: nonce\0")?;
    // The 2 marks the last record.
    let padded = [text, &[2]].concat();
    let sealed = Aes128Gcm::new_from_slice(&content)
        .map_err(bad)?
        .encrypt(Nonce::from_slice(&nonce), padded.as_slice())
        .map_err(bad)?;
    let mut out = salt.to_vec();
    out.extend_from_slice(&4096u32.to_be_bytes());
    out.push(sender.as_bytes().len() as u8);
    out.extend_from_slice(sender.as_bytes());
    out.extend_from_slice(&sealed);
    Ok(out)
}

/// The body of a push message for the browser with this public key and auth secret.
///
/// # Safety
/// Every pointer must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_push_encrypt(
    browser: *const u8,
    browser_len: usize,
    auth: *const u8,
    auth_len: usize,
    text: *const u8,
    text_len: usize,
) -> u64 {
    let (browser, auth, text) =
        unsafe { (slice(browser, browser_len), slice(auth, auth_len), slice(text, text_len)) };
    reply(|| encrypt(browser, auth, text))
}
