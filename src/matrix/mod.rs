//! LED matrices: panels of LEDs on a WLED controller that show scores, names and animations.
//! layout: the wiring. show: what is set on the Matrix page. picture: draws it. runtime: follows the game.

pub mod acts;
pub mod backgrounds;
pub mod canvas;
pub mod font;
pub mod icons;
pub mod layout;
pub mod looks;
pub mod picture;
pub mod runtime;
pub mod show;
#[cfg(test)]
mod tests;

use layout::MatrixLayout;
use picture::Picture;

/// One matrix as the LED thread plays it
#[derive(Clone, Debug)]
pub struct Panel {
    pub layout: MatrixLayout,
    pub picture: Picture,
}

impl Panel {
    /// r, g, b in the order of the LEDs
    pub fn frame(&self, now: f64) -> Vec<u8> {
        let (w, h) = (self.layout.width(), self.layout.height());
        if self.picture.wiring == 2 {
            let k = self.picture.show.brightness as f32 / 100.0;
            return picture::path_frame((w * h) as usize, (now - self.picture.mode_since) as f32, k);
        }
        self.layout.wire(&self.picture.draw(w, h, now))
    }
}
