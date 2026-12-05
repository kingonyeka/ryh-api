import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { type VideoAccessTier, type VideoKind, type VideoStatus } from '../domain/video.types';

export class CreateUploadDto {
  @ApiProperty({ example: 'Metabolic Reset Masterclass' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  title!: string;

  @ApiPropertyOptional({ example: 'Full 45-minute deep dive hosted on Vimeo.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ example: 104857600, description: 'File size in bytes for Vimeo TUS upload' })
  @IsInt()
  @Min(1)
  sizeBytes!: number;

  @ApiPropertyOptional({ enum: ['content', 'ad'], default: 'content' })
  @IsOptional()
  @IsEnum(['content', 'ad'])
  kind?: VideoKind;

  @ApiProperty({ enum: ['free', 'premium'], example: 'premium' })
  @IsEnum(['free', 'premium'])
  accessTier!: VideoAccessTier;

  @ApiProperty({ example: 2900, description: '0 for free/ad videos, > 0 for premium videos' })
  @IsInt()
  @Min(0)
  priceCents!: number;

  @ApiPropertyOptional({ example: 'USD', default: 'USD' })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  allowDownload?: boolean;

  @ApiPropertyOptional({ description: 'Optional ID of an uploaded ad/preview video for this premium video' })
  @IsOptional()
  @IsString()
  previewAdVideoId?: string | null;
}

export class UpdateVideoDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ enum: ['free', 'premium'] })
  @IsOptional()
  @IsEnum(['free', 'premium'])
  accessTier?: VideoAccessTier;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  priceCents?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowDownload?: boolean;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  previewAdVideoId?: string | null;
}

export class ListVideosQueryDto {
  @ApiPropertyOptional({ enum: ['content', 'ad'] })
  @IsOptional()
  @IsEnum(['content', 'ad'])
  kind?: VideoKind;

  @ApiPropertyOptional({ enum: ['free', 'premium'] })
  @IsOptional()
  @IsEnum(['free', 'premium'])
  accessTier?: VideoAccessTier;

  @ApiPropertyOptional({ enum: ['uploading', 'processing', 'ready', 'failed'] })
  @IsOptional()
  @IsEnum(['uploading', 'processing', 'ready', 'failed'])
  status?: VideoStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class PreviewQueryDto {
  @ApiPropertyOptional({ description: 'Optional favorite ad video ID to preview before paying' })
  @IsOptional()
  @IsString()
  adVideoId?: string;
}

export class StreamQueryDto {
  @ApiPropertyOptional({ description: 'Force refresh of Vimeo streaming and download links' })
  @IsOptional()
  @IsString()
  refresh?: string;
}

export class ConfirmPurchaseDto {
  @ApiPropertyOptional({ description: 'Provider reference returned by checkout' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  providerReference?: string;
}
