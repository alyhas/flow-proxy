class BaseGenerationController {
  constructor({ session, request, onStage = async () => {} }) {
    this.session = session;
    this.request = request;
    this.onStage = onStage;
  }

  async applyOptionalRatio() {
    if (!this.request.ratio) {
      return;
    }

    try {
      await this.session.selectRatio(this.request.ratio);
    } catch (error) {
      if (error?.message === 'Aspect ratio button not found') {
        return;
      }

      throw error;
    }
  }

  async generateImage() {
    await this.onStage('submitting');
    return this.session.generateImage(this.request.prompt, {
      onStage: this.onStage,
      promptAlreadySet: true,
    });
  }

  async generateVideo() {
    await this.onStage('submitting');
    return this.session.generateVideo(this.request.prompt, {
      onStage: this.onStage,
      promptAlreadySet: true,
    });
  }
}

export class TextToImageController extends BaseGenerationController {
  async run() {
    await this.session.selectMode('image');
    await this.session.setPrompt(this.request.prompt);
    if (this.request.ratio) {
      await this.session.selectRatio(this.request.ratio);
    }

    return this.generateImage();
  }
}

export class TextToVideoController extends BaseGenerationController {
  async run() {
    await this.session.selectMode('video');
    await this.session.setPrompt(this.request.prompt);
    if (this.request.ratio) {
      await this.session.selectRatio(this.request.ratio);
    }
    if (this.request.duration != null) {
      await this.session.selectDuration(`${this.request.duration}s`);
    }
    if (this.request.quality) {
      await this.session.selectQuality(this.request.quality);
    }

    return this.generateVideo();
  }
}

export class ImageToImageController extends BaseGenerationController {
  async run() {
    await this.session.selectMode('image');
    await this.session.setPrompt(this.request.prompt);
    await this.applyOptionalRatio();
    await this.onStage('uploading');
    await this.session.uploadSourceImage(this.request.source.filePath);

    return this.generateImage();
  }
}

export class ImageToVideoController extends BaseGenerationController {
  async run() {
    await this.session.selectMode('video');
    await this.session.setPrompt(this.request.prompt);
    await this.applyOptionalRatio();
    if (this.request.duration != null) {
      await this.session.selectDuration(`${this.request.duration}s`);
    }
    if (this.request.quality) {
      await this.session.selectQuality(this.request.quality);
    }
    await this.onStage('uploading');
    await this.session.uploadSourceImage(this.request.source.filePath);

    return this.generateVideo();
  }
}

export function createGenerationController({ session, request, onStage }) {
  switch (request.mode) {
    case 'text-to-image':
      return new TextToImageController({ session, request, onStage });
    case 'text-to-video':
      return new TextToVideoController({ session, request, onStage });
    case 'image-to-image':
      return new ImageToImageController({ session, request, onStage });
    case 'image-to-video':
      return new ImageToVideoController({ session, request, onStage });
    default:
      throw new Error(`Unsupported generation mode: ${request.mode}`);
  }
}

export default {
  TextToImageController,
  TextToVideoController,
  ImageToImageController,
  ImageToVideoController,
  createGenerationController,
};
