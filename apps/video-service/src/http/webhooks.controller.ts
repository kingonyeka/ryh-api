import { Body, Controller, Headers, HttpCode, Post, Req, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@ryh/auth';

import { VideoService } from '../application/video.service';

interface RawBodyRequest {
  rawBody?: Buffer;
}

@ApiTags('webhooks')
@Controller({ path: 'webhooks', version: VERSION_NEUTRAL })
export class WebhooksController {
  constructor(private readonly videos: VideoService) {}

  @Post('vimeo')
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Handle Vimeo upload/transcode completion webhooks' })
  handleVimeoWebhook(
    @Req() req: RawBodyRequest,
    @Headers('x-vimeo-signature') signature: string | undefined,
    @Body() payload: { uri?: string; video?: { uri?: string }; video_id?: string | number },
  ) {
    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(payload ?? {});
    return this.videos.handleVimeoWebhook(rawBody, signature, payload ?? {});
  }

  @Post('video-payments')
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Handle signed payment webhooks to unlock purchased premium videos' })
  handlePaymentWebhook(
    @Req() req: RawBodyRequest,
    @Headers('x-payment-signature') signature: string | undefined,
    @Body()
    payload: {
      event?: string;
      status?: 'paid' | 'failed' | 'refunded';
      purchaseId?: string;
      providerReference?: string;
    },
  ) {
    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(payload ?? {});
    return this.videos.handlePaymentWebhook(rawBody, signature, payload ?? {});
  }
}
