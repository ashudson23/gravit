// Old: chunk.vendor.js module 659 (JPEG decoder, a fork of pdf.js' jpg.js).
import { Color } from "./color.ts";
import { JpegImage, type ImageDataLike } from "./jpeg-image.ts";

export { decodeJpegComponents, JpegImage, type ImageDataLike } from "./jpeg-image.ts";

class JpegColorImage extends JpegImage {
  /** Fills RGBA image data; CMYK goes through Color.cmykToRGB. */
  copyToImageData(imageData: ImageDataLike): void {
    const width = imageData.width;
    const height = imageData.height;
    const imageDataArray = imageData.data;
    const data = this.getData(width, height);
    let i = 0;
    let j = 0;
    switch (this.components.length) {
      case 1:
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const value = data[i++] as number;
            imageDataArray[j++] = value;
            imageDataArray[j++] = value;
            imageDataArray[j++] = value;
            imageDataArray[j++] = 255;
          }
        }
        break;
      case 3:
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const r = data[i++] as number;
            const g = data[i++] as number;
            const b = data[i++] as number;
            imageDataArray[j++] = r;
            imageDataArray[j++] = g;
            imageDataArray[j++] = b;
            imageDataArray[j++] = 255;
          }
        }
        break;
      case 4:
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const cmyk = [
              (data[i++] as number) / 255,
              (data[i++] as number) / 255,
              (data[i++] as number) / 255,
              (data[i++] as number) / 255,
            ];
            const rgb = Color.cmykToRGB(cmyk);
            imageDataArray[j++] = rgb[0] as number;
            imageDataArray[j++] = rgb[1] as number;
            imageDataArray[j++] = rgb[2] as number;
            imageDataArray[j++] = 255;
          }
        }
        break;
      default:
        throw "Unsupported color mode";
    }
  }
}

/**
 * A decoded JPEG with its color space. Gravit uses it to draw CMYK JPEGs,
 * which browsers render without converting through a profile.
 */
export class JpegDecoder {
  static ColorSpace = { CMYK: "cmyk", RGB: "rgb", GRAY: "gray" } as const;

  _decoder: JpegColorImage;
  _data: Uint8Array | null = null;

  constructor(data: Uint8Array) {
    this._decoder = new JpegColorImage();
    this._decoder.parse(data);
  }

  getColorSpace(): string | null {
    switch (this._decoder.components.length) {
      case 1:
        return JpegDecoder.ColorSpace.GRAY;
      case 3:
        return JpegDecoder.ColorSpace.RGB;
      case 4:
        return JpegDecoder.ColorSpace.CMYK;
      default:
        return null;
    }
  }

  /** RGBA pixels at the image's own size, decoded once. */
  getData(): Uint8Array {
    if (!this._data) {
      const imageData = {
        width: this._decoder.width,
        height: this._decoder.height,
        data: new Uint8Array(this._decoder.width * this._decoder.height * 4),
      };
      this._decoder.copyToImageData(imageData);
      this._data = imageData.data;
    }
    return this._data;
  }
}
