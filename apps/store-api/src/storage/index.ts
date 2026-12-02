export { StorageModule } from './storage.module';
export { type IStorageService, STORAGE_SERVICE } from './storage.service.interface';
export {
  PRODUCTS_SUBDIR,
  BRANDING_SUBDIR,
  IMPORTS_SUBDIR,
  CONTENT_SUBDIR,
  MEDIA_SUBDIR,
  STORAGE_SUBDIRS,
  type StorageSubdir,
  isStorageSubdir,
} from './storage-subdirs';
export { LocalDiskStorageService } from './local-disk-storage.service';
export { ImageProcessor, type ImageProbe, type ProcessedImage } from './image-processor.service';
export { sanitizeSvg } from './sanitize-svg';
export { GifStructureError, stripGifMetadata } from './strip-gif-metadata';
export { SEED_IMAGE_FILE_NAME_SOURCE, SEED_IMAGE_URL_PATTERN } from './seed-image-name';
