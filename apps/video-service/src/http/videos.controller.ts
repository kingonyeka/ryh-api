import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AllowKinds,
  CurrentPrincipal,
  Permissions,
  type Principal,
  Public,
  RequirePermissions,
  TOKEN_VERIFIER,
  type TokenVerifier,
} from '@ryh/auth';
import { Idempotent } from '@ryh/idempotency';

import { VideoService } from '../application/video.service';

import {
  ConfirmPurchaseDto,
  CreateUploadDto,
  ListVideosQueryDto,
  PreviewQueryDto,
  StreamQueryDto,
  UpdateVideoDto,
} from './video.dto';

@ApiTags('videos')
@Controller({ path: 'video', version: '1' })
export class VideosController {
  constructor(
    private readonly videos: VideoService,
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
  ) {}

  @Post('videos/uploads')
  @ApiBearerAuth()
  @RequirePermissions(Permissions.CoursesEdit)
  @Idempotent()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Create a Vimeo TUS upload ticket and register a free, ad, or premium video' })
  createUpload(@CurrentPrincipal() principal: Principal, @Body() dto: CreateUploadDto) {
    return this.videos.createUpload(principal.sub, {
      title: dto.title,
      description: dto.description,
      sizeBytes: dto.sizeBytes,
      kind: dto.kind ?? 'content',
      accessTier: dto.accessTier,
      priceCents: dto.priceCents,
      currency: dto.currency,
      allowDownload: dto.allowDownload,
      previewAdVideoId: dto.previewAdVideoId,
    });
  }

  @Get('videos')
  @Public()
  @ApiOperation({ summary: 'List ready videos with pricing, preview info and caller access flag' })
  async listVideos(@Query() query: ListVideosQueryDto, @Headers('authorization') authorization?: string) {
    const caller = await this.resolveOptionalCaller(authorization);
    return this.videos.listVideos(query, caller);
  }

  @Get('ads')
  @Public()
  @ApiOperation({ summary: 'List ready ad/preview videos users can preview before paying' })
  async listAds(@Headers('authorization') authorization?: string) {
    const caller = await this.resolveOptionalCaller(authorization);
    return this.videos.listAds(caller);
  }

  @Get('me/library')
  @ApiBearerAuth()
  @AllowKinds('patient', 'staff')
  @ApiOperation({ summary: 'List all premium videos permanently unlocked by the current user' })
  myLibrary(@CurrentPrincipal() principal: Principal) {
    return this.videos.getMyLibrary(principal.sub);
  }

  @Get('videos/:videoId')
  @Public()
  @ApiOperation({ summary: 'Get video metadata, pricing and access status' })
  async getVideo(@Param('videoId') videoId: string, @Headers('authorization') authorization?: string) {
    const caller = await this.resolveOptionalCaller(authorization);
    return this.videos.getVideo(videoId, caller);
  }

  @Patch('videos/:videoId')
  @ApiBearerAuth()
  @RequirePermissions(Permissions.CoursesEdit)
  @ApiOperation({ summary: 'Update video metadata, pricing, preview ad or download policy' })
  updateVideo(@Param('videoId') videoId: string, @Body() dto: UpdateVideoDto) {
    return this.videos.updateVideo(videoId, dto);
  }

  @Delete('videos/:videoId')
  @ApiBearerAuth()
  @RequirePermissions(Permissions.CoursesEdit)
  @ApiOperation({ summary: 'Delete a video from the service and Vimeo' })
  deleteVideo(@Param('videoId') videoId: string) {
    return this.videos.deleteVideo(videoId);
  }

  @Post('videos/:videoId/sync')
  @HttpCode(200)
  @ApiBearerAuth()
  @RequirePermissions(Permissions.CoursesEdit)
  @ApiOperation({ summary: 'Sync transcoding status, playback URLs and download links from Vimeo' })
  syncVideo(@Param('videoId') videoId: string) {
    return this.videos.syncFromVimeo(videoId);
  }

  @Get('videos/:videoId/preview')
  @Public()
  @ApiOperation({ summary: 'Watch the preview or chosen favorite ad for a video before paying' })
  async previewVideo(
    @Param('videoId') videoId: string,
    @Query() query: PreviewQueryDto,
    @Headers('authorization') authorization?: string,
  ) {
    const caller = await this.resolveOptionalCaller(authorization);
    return this.videos.getPreview(videoId, query.adVideoId, caller);
  }

  @Post('videos/:videoId/checkout')
  @ApiBearerAuth()
  @AllowKinds('patient', 'staff')
  @Idempotent()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Start a purchase for a premium video' })
  checkout(@Param('videoId') videoId: string, @CurrentPrincipal() principal: Principal) {
    return this.videos.checkout(videoId, principal.sub);
  }

  @Post('purchases/:purchaseId/confirm')
  @HttpCode(200)
  @ApiBearerAuth()
  @AllowKinds('patient', 'staff')
  @Idempotent()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Verify payment completion and grant lifetime video access' })
  confirmPurchase(
    @Param('purchaseId') purchaseId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() dto: ConfirmPurchaseDto,
  ) {
    return this.videos.confirmPurchase(purchaseId, principal, dto.providerReference);
  }

  @Get('videos/:videoId/stream')
  @Public()
  @ApiOperation({ summary: 'Get Vimeo streaming URLs (embed, HLS, progressive) for free or paid videos' })
  async streamVideo(
    @Param('videoId') videoId: string,
    @Query() query: StreamQueryDto,
    @Headers('authorization') authorization?: string,
  ) {
    const caller = await this.resolveOptionalCaller(authorization);
    return this.videos.getStreamAccess(videoId, caller, query.refresh === 'true');
  }

  @Get('videos/:videoId/download')
  @Public()
  @ApiOperation({ summary: 'Get Vimeo download links for free or permanently unlocked videos' })
  async downloadVideo(
    @Param('videoId') videoId: string,
    @Query() query: StreamQueryDto,
    @Headers('authorization') authorization?: string,
  ) {
    const caller = await this.resolveOptionalCaller(authorization);
    return this.videos.getDownloadAccess(videoId, caller, query.refresh === 'true');
  }

  private async resolveOptionalCaller(authorization?: string): Promise<Principal | undefined> {
    if (!authorization?.startsWith('Bearer ')) return undefined;
    const token = authorization.slice(7).trim();
    if (!token) return undefined;
    try {
      return await this.verifier.verify(token);
    } catch {
      return undefined;
    }
  }
}
