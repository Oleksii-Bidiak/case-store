import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiExtraModels,
} from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { SeoSettingsService } from './seo-settings.service';
import { StoreLogoService } from './store-logo.service';
import { UpdateSeoSettingsDto, SeoHealthResponseEnvelope, SetLogoFromLibraryDto } from './dto';
import { ALLOWED_LOGO_MIME, LOGO_MULTER_MAX_BYTES } from './store-logo.constants';
import { PermissionGuard, RequirePermission } from '../auth/permissions';
// The `auth/decorators` sub-barrel, NOT the `../auth` barrel — see media.controller.ts.
import { CurrentUser } from '../auth/decorators';
import { SeoSettingsEntity, SeoHealthEntity } from './entities';
import { SeoSettingsResponseEnvelope } from './seo-settings.controller';

/**
 * Multer options for the logo upload. The file is buffered in memory (no temp
 * files) so nothing untrusted ever touches the disk before it has been sanitized
 * / re-encoded. This `fileFilter` is the first of two MIME gates; StoreLogoService
 * re-checks the type and enforces the stricter 1 MB business limit (→ 413).
 */
const logoMulterOptions = {
  storage: memoryStorage(),
  // UTF-8 file names, as in `imageMulterOptions` (TASK-1731): the logo is a
  // library asset since TASK-2041, and its original name is the card's label.
  defParamCharset: 'utf8',
  limits: { fileSize: LOGO_MULTER_MAX_BYTES, files: 1 },
  fileFilter: (
    _req: unknown,
    file: { mimetype: string },
    cb: (error: Error | null, acceptFile: boolean) => void,
  ): void => {
    if (ALLOWED_LOGO_MIME.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new BadRequestException(`Unsupported file type: ${file.mimetype}`), false);
    }
  },
};

/**
 * The logo routes carry no version token (they are separate actions, not the SEO form),
 * but they DO move the row's `updatedAt` (TASK-2537). The response is the whole settings
 * entity with the new one — an open SEO form must continue from it, or its next save is
 * a 409 STALE_WRITE of its own making.
 */
const LOGO_MOVES_VERSION = (what: string): string =>
  `${what}. Moves the settings' updatedAt — the SEO form must take the returned one as ` +
  'its expectedUpdatedAt (TASK-2537)';

/**
 * Admin controller for managing the singleton SEO settings.
 *
 *   PUT    /api/admin/seo-settings         — save the SEO form (ADMIN, expectedUpdatedAt)
 *   GET    /api/admin/seo-settings/health  — SEO-health checklist counts (ADMIN)
 *   POST   /api/admin/seo-settings/logo    — upload the store logo (ADMIN)
 *   PUT    /api/admin/seo-settings/logo    — use a media-library asset as the logo (ADMIN)
 *   DELETE /api/admin/seo-settings/logo    — remove the store logo (ADMIN)
 */
@ApiTags('SeoSettings')
@ApiExtraModels(
  SeoSettingsEntity,
  SeoSettingsResponseEnvelope,
  SeoHealthEntity,
  SeoHealthResponseEnvelope,
)
@Controller('admin/seo-settings')
@UseGuards(PermissionGuard)
@RequirePermission('settings:seo')
export class AdminSeoSettingsController {
  constructor(
    private readonly service: SeoSettingsService,
    private readonly logoService: StoreLogoService,
  ) {}

  /**
   * PUT /api/admin/seo-settings
   *
   * Writes the provided fields to the singleton SEO-settings row, then triggers a
   * storefront revalidation. All fields but `expectedUpdatedAt` are optional — send only
   * the fields you want to change. Admin-only.
   */
  @Put()
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Update SEO settings (admin)' })
  @ApiResponse({
    status: 200,
    description: 'SEO settings updated',
    type: SeoSettingsResponseEnvelope,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid input data (including a missing expectedUpdatedAt)',
  })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE (expectedUpdatedAt is no longer current — a colleague saved first, ' +
      'or a logo route moved it; reload and retry, TASK-2537)',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized — authentication required' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async update(@Body() dto: UpdateSeoSettingsDto): Promise<SeoSettingsResponseEnvelope> {
    const data = await this.service.updateSettings(dto);

    return { data };
  }

  /**
   * GET /api/admin/seo-settings/health
   *
   * Returns the six catalog COUNTs (products / categories / pages: how many live
   * rows lack their own metaTitle, and how many are live in total) powering the
   * «SEO-здоров'я» checklist on /settings/seo. Admin-only. (TASK-269)
   */
  @Get('health')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get SEO health checklist (admin)',
    operationId: 'adminSeoSettingsControllerGetHealth',
  })
  @ApiResponse({
    status: 200,
    description: 'SEO-health catalog counts',
    type: SeoHealthResponseEnvelope,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized — authentication required' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async getHealth(): Promise<SeoHealthResponseEnvelope> {
    const data = await this.service.getHealth();

    return { data };
  }

  /**
   * POST /api/admin/seo-settings/logo
   *
   * Uploads the store logo (multipart/form-data, single field `file`). Accepts
   * SVG + PNG/WebP/JPEG up to 1 MB; SVG is sanitized and raster is re-encoded
   * before it is stored. Writes `logoUrl` on the singleton and returns the updated
   * settings. Admin-only. (TASK-299)
   */
  @Post('logo')
  @UseInterceptors(FileInterceptor('file', logoMulterOptions))
  @ApiBearerAuth('access-token')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload the store logo (admin)',
    operationId: 'adminSeoSettingsControllerUploadLogo',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiResponse({
    status: 201,
    description: LOGO_MOVES_VERSION('Logo uploaded'),
    type: SeoSettingsResponseEnvelope,
  })
  @ApiResponse({ status: 400, description: 'Missing file, or unsafe/unrenderable SVG' })
  @ApiResponse({ status: 401, description: 'Unauthorized — authentication required' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  @ApiResponse({ status: 413, description: 'File exceeds the 1 MB limit' })
  @ApiResponse({ status: 415, description: 'Unsupported file type' })
  async uploadLogo(
    @CurrentUser('id') uploadedById: string,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<SeoSettingsResponseEnvelope> {
    const data = await this.logoService.uploadLogo(file, uploadedById);

    return { data };
  }

  /**
   * PUT /api/admin/seo-settings/logo
   *
   * Makes an existing media-library asset the store logo (TASK-2041). The URL is
   * read off the asset; SVG, PNG, JPEG and WebP assets are accepted, a GIF is
   * not. The previous logo file is kept when it is itself a library asset.
   */
  @Put('logo')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Set the store logo from the media library (admin)',
    operationId: 'adminSeoSettingsControllerSetLogoFromLibrary',
  })
  @ApiResponse({
    status: 200,
    description: LOGO_MOVES_VERSION('Logo set'),
    type: SeoSettingsResponseEnvelope,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid asset id, or an asset type that cannot be the logo (e.g. GIF)',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized — authentication required' })
  @ApiResponse({ status: 403, description: 'Forbidden — settings:seo required' })
  @ApiResponse({
    status: 404,
    description:
      'Media asset not found — including one deleted from the library while this pick waited ' +
      'for it (TASK-2517)',
  })
  async setLogoFromLibrary(
    @Body() dto: SetLogoFromLibraryDto,
  ): Promise<SeoSettingsResponseEnvelope> {
    const data = await this.logoService.setLogoFromLibrary(dto.mediaAssetId);

    return { data };
  }

  /**
   * DELETE /api/admin/seo-settings/logo
   *
   * Clears `logoUrl` and removes the stored file from disk. Returns the updated
   * settings so the caller does not need a follow-up read. Admin-only. (TASK-299)
   */
  @Delete('logo')
  @HttpCode(200)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Remove the store logo (admin)',
    operationId: 'adminSeoSettingsControllerDeleteLogo',
  })
  @ApiResponse({
    status: 200,
    description: LOGO_MOVES_VERSION('Logo removed'),
    type: SeoSettingsResponseEnvelope,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized — authentication required' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async deleteLogo(): Promise<SeoSettingsResponseEnvelope> {
    const data = await this.logoService.deleteLogo();

    return { data };
  }
}
