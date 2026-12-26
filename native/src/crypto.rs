//! Crypto for the vault and backups. Changing a parameter makes existing data unreadable.

use crate::{ERR_CRYPTO, Failure, reply, slice};
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, Payload};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};

fn cipher(key: &[u8]) -> Result<XChaCha20Poly1305, Failure> {
    XChaCha20Poly1305::new_from_slice(key).map_err(|_| Failure::new(ERR_CRYPTO, "invalid key length"))
}

fn nonce(bytes: &[u8]) -> Result<&XNonce, Failure> {
    if bytes.len() != 24 {
        return Err(Failure::new(ERR_CRYPTO, "invalid nonce length"));
    }
    Ok(XNonce::from_slice(bytes))
}

/// Argon2id v19 with 19 MiB, 2 passes and 1 lane, producing 32 bytes.
pub fn derive(pass: &[u8], salt: &[u8]) -> Result<Vec<u8>, Failure> {
    let params = Params::new(19456, 2, 1, Some(32)).map_err(|e| Failure::new(ERR_CRYPTO, e.to_string()))?;
    let mut out = vec![0u8; 32];
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(pass, salt, &mut out)
        .map_err(|e| Failure::new(ERR_CRYPTO, e.to_string()))?;
    Ok(out)
}

/// See `derive`.
///
/// # Safety
/// Each pointer must address its given length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_argon2id(pass: *const u8, pass_len: usize, salt: *const u8, salt_len: usize) -> u64 {
    let (pass, salt) = unsafe { (slice(pass, pass_len), slice(salt, salt_len)) };
    reply(|| derive(pass, salt))
}

/// Also authenticates `aad`, which stays readable.
///
/// # Safety
/// Each pointer must address its given length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_xchacha_seal(
    key: *const u8, key_len: usize, iv: *const u8, iv_len: usize, data: *const u8, data_len: usize, aad: *const u8,
    aad_len: usize,
) -> u64 {
    let (key, iv, msg, aad) =
        unsafe { (slice(key, key_len), slice(iv, iv_len), slice(data, data_len), slice(aad, aad_len)) };
    reply(|| {
        cipher(key)?.encrypt(nonce(iv)?, Payload { msg, aad }).map_err(|_| Failure::new(ERR_CRYPTO, "encryption failed"))
    })
}

/// # Safety
/// Each pointer must address its given length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_xchacha_open(
    key: *const u8, key_len: usize, iv: *const u8, iv_len: usize, data: *const u8, data_len: usize, aad: *const u8,
    aad_len: usize,
) -> u64 {
    let (key, iv, msg, aad) =
        unsafe { (slice(key, key_len), slice(iv, iv_len), slice(data, data_len), slice(aad, aad_len)) };
    reply(|| {
        cipher(key)?.decrypt(nonce(iv)?, Payload { msg, aad }).map_err(|_| Failure::new(ERR_CRYPTO, "decryption failed"))
    })
}

/// Whether `signature` is RS256 over `message` by the key with this modulus and exponent. Answers one byte.
///
/// # Safety
/// Every pointer must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_rs256_verify(
    modulus: *const u8,
    modulus_len: usize,
    exponent: *const u8,
    exponent_len: usize,
    message: *const u8,
    message_len: usize,
    signature: *const u8,
    signature_len: usize,
) -> u64 {
    let (n, e, message, signature) = unsafe {
        (slice(modulus, modulus_len), slice(exponent, exponent_len), slice(message, message_len), slice(signature, signature_len))
    };
    reply(|| {
        let key = ring::signature::RsaPublicKeyComponents { n, e };
        let is_valid = key.verify(&ring::signature::RSA_PKCS1_2048_8192_SHA256, message, signature).is_ok();
        Ok(vec![is_valid as u8])
    })
}
