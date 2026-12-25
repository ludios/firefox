/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

extern crate gleam;
extern crate swgl;

use gleam::gl::{self, Gl};
use swgl::Context;

fn create_texture(
    ctx: &Context,
    format: gl::GLenum,
    width: i32,
    height: i32,
    data: &[u8],
) -> gl::GLuint {
    let (internal_format, format) = match format {
        gl::RED => (gl::R8, gl::RED),
        _ => (gl::RGBA8, gl::BGRA),
    };
    let texture = ctx.gen_textures(1)[0];
    ctx.bind_texture(gl::TEXTURE_2D, texture);
    ctx.tex_image_2d(
        gl::TEXTURE_2D,
        0,
        internal_format as i32,
        width,
        height,
        0,
        format,
        gl::UNSIGNED_BYTE,
        Some(data),
    );
    texture
}

fn read_texture(ctx: &Context, texture: gl::GLuint, width: i32, height: i32) -> Vec<u8> {
    let fbo = ctx.gen_framebuffers(1)[0];
    ctx.bind_framebuffer(gl::READ_FRAMEBUFFER, fbo);
    ctx.framebuffer_texture_2d(
        gl::READ_FRAMEBUFFER,
        gl::COLOR_ATTACHMENT0,
        gl::TEXTURE_2D,
        texture,
        0,
    );
    ctx.read_pixels(0, 0, width, height, gl::BGRA, gl::UNSIGNED_BYTE)
}

#[test]
fn mask_applies_to_whole_row() {
    let ctx = Context::create();
    ctx.make_current();
    let texture = create_texture(&ctx, gl::BGRA, 7, 1, &[200; 7 * 4]);
    let mask = create_texture(&ctx, gl::RED, 7, 1, &[0; 7]);
    ctx.lock_texture(texture)
        .unwrap()
        .apply_mask(&ctx.lock_texture(mask).unwrap());
    assert_eq!(read_texture(&ctx, texture, 7, 1), [0; 7 * 4]);
    ctx.destroy();
}
