//! Looking at uploaded images and making smaller copies of large ones.

use crate::{ERR_INTERNAL, Failure, reply, slice};
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, imageops::FilterType};
use std::io::Cursor;

/// Refuses images that would take more memory than this to open.
const MAX_ALLOC: u64 = 1 << 30;

fn bad(_: impl std::fmt::Display) -> Failure {
    Failure::new(ERR_INTERNAL, "Invalid image")
}

type Reader<'a> = ImageReader<Cursor<&'a [u8]>>;

fn reader(data: &[u8]) -> Result<(Reader<'_>, &'static str), Failure> {
    let mut reader = ImageReader::new(Cursor::new(data)).with_guessed_format().map_err(bad)?;
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_ALLOC);
    reader.limits(limits);
    let name = match reader.format() {
        Some(ImageFormat::Jpeg) => "jpeg",
        Some(ImageFormat::Png) => "png",
        Some(ImageFormat::WebP) => "webp",
        Some(ImageFormat::Gif) => "gif",
        _ => return Err(bad("unsupported")),
    };
    Ok((reader, name))
}

/// Opens an image the way up a camera meant it.
fn upright(data: &[u8]) -> Result<DynamicImage, Failure> {
    let mut decoder = reader(data)?.0.into_decoder().map_err(bad)?;
    let orientation = decoder.orientation().map_err(bad)?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(bad)?;
    image.apply_orientation(orientation);
    Ok(image)
}

/// Answers `[width: u32][height: u32][format]` from the file's header.
///
/// # Safety
/// `data` must be readable for `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_image_probe(data: *const u8, len: usize) -> u64 {
    let data = unsafe { slice(data, len) };
    reply(|| {
        let (reader, name) = reader(data)?;
        let (width, height) = reader.into_dimensions().map_err(bad)?;
        let mut out = width.to_le_bytes().to_vec();
        out.extend_from_slice(&height.to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        Ok(out)
    })
}

/// Answers a JPEG whose longer side is `longest` pixels, or as large as before if that is smaller.
///
/// # Safety
/// `data` must be readable for `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_image_shrink(data: *const u8, len: usize, longest: u32) -> u64 {
    let data = unsafe { slice(data, len) };
    reply(|| {
        let image = upright(data)?;
        let scale = (f64::from(longest) / f64::from(image.width().max(image.height()))).min(1.0);
        let side = |n: u32| (f64::from(n) * scale).round().max(1.0) as u32;
        let (width, height) = (side(image.width()), side(image.height()));
        let small = if scale < 1.0 { image.resize_exact(width, height, FilterType::Lanczos3) } else { image };
        let mut out = Vec::new();
        small.to_rgb8().write_with_encoder(JpegEncoder::new_with_quality(&mut out, 85)).map_err(bad)?;
        Ok(out)
    })
}
