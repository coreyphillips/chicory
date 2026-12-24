#import <UIKit/UIKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTUtils.h>

static const NSUInteger kChicoryMaxBackupBytes = 64 * 1024 * 1024;

// OS Files document picker for passphrase-encrypted .chicory backups and opt-in
// automatic cloud sync via security-scoped bookmarks (iCloud Drive, Nextcloud,
// Google Drive, or On My iPhone) without cloud SDKs or extra entitlements.
@interface ChicoryBackupFile : NSObject <RCTBridgeModule, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate>
@end

typedef NS_ENUM(NSInteger, ChicoryPickerMode) {
  ChicoryPickerModeSave,
  ChicoryPickerModePick,
  ChicoryPickerModeCloudDest,
};

@implementation ChicoryBackupFile {
  RCTPromiseResolveBlock _resolve;
  RCTPromiseRejectBlock _reject;
  ChicoryPickerMode _mode;
  NSURL *_tempExportUrl;
}

RCT_EXPORT_MODULE()

+ (BOOL)requiresMainQueueSetup { return NO; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }

- (void)cleanupTempExport
{
  if (_tempExportUrl) {
    [[NSFileManager defaultManager] removeItemAtURL:_tempExportUrl error:nil];
    _tempExportUrl = nil;
  }
}

RCT_EXPORT_METHOD(save:(NSString *)filename
                  base64:(NSString *)base64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  [self presentExportWithFilename:filename base64:base64 mode:ChicoryPickerModeSave resolve:resolve reject:reject];
}

RCT_EXPORT_METHOD(pickCloudDestination:(NSString *)filename
                  base64:(NSString *)base64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  [self presentExportWithFilename:filename base64:base64 mode:ChicoryPickerModeCloudDest resolve:resolve reject:reject];
}

- (void)presentExportWithFilename:(NSString *)filename
                           base64:(NSString *)base64
                             mode:(ChicoryPickerMode)mode
                          resolve:(RCTPromiseResolveBlock)resolve
                           reject:(RCTPromiseRejectBlock)reject
{
  UIViewController *presenter = RCTPresentedViewController();
  if (!presenter.view.window || _resolve || presenter.isBeingDismissed) {
    reject(@"PICKER_UNAVAILABLE", @"Could not open the file saver.", nil);
    return;
  }
  NSData *data = [[NSData alloc] initWithBase64EncodedString:base64 options:0];
  if (!data || data.length == 0) {
    reject(@"BAD_ARCHIVE", @"Backup data could not be decoded.", nil);
    return;
  }
  if (data.length > kChicoryMaxBackupBytes) {
    reject(@"BACKUP_TOO_LARGE", @"Backup exceeds the maximum file size.", nil);
    return;
  }
  NSString *safeName = [filename lastPathComponent];
  if (safeName.length == 0) safeName = @"chicory-backup.chicory";
  NSURL *tempDir = [NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES];
  NSURL *tempUrl = [tempDir URLByAppendingPathComponent:safeName];
  NSError *writeError = nil;
  if (![data writeToURL:tempUrl options:NSDataWritingAtomic | NSDataWritingFileProtectionComplete error:&writeError]) {
    reject(@"WRITE_FAILED", writeError.localizedDescription ?: @"Could not prepare the backup file.", writeError);
    return;
  }
  UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForExportingURLs:@[tempUrl] asCopy:YES];
  picker.delegate = self;
  _resolve = resolve;
  _reject = reject;
  _mode = mode;
  _tempExportUrl = tempUrl;
  [presenter presentViewController:picker animated:YES completion:nil];
  picker.presentationController.delegate = self;
}

RCT_EXPORT_METHOD(writePersisted:(NSString *)handle
                  base64:(NSString *)base64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  NSData *bookmarkData = [[NSData alloc] initWithBase64EncodedString:handle options:0];
  NSData *data = [[NSData alloc] initWithBase64EncodedString:base64 options:0];
  if (!bookmarkData || !data || data.length == 0) {
    reject(@"BAD_HANDLE", @"Saved cloud backup destination is invalid.", nil);
    return;
  }
  if (data.length > kChicoryMaxBackupBytes) {
    reject(@"BACKUP_TOO_LARGE", @"Backup exceeds the maximum file size.", nil);
    return;
  }
  BOOL stale = NO;
  NSError *resolveError = nil;
  NSURL *url = [NSURL URLByResolvingBookmarkData:bookmarkData options:0 relativeToURL:nil bookmarkDataIsStale:&stale error:&resolveError];
  if (!url || resolveError) {
    reject(@"BOOKMARK_FAILED", resolveError.localizedDescription ?: @"Re-select your cloud backup file in Settings.", resolveError);
    return;
  }
  BOOL accessed = [url startAccessingSecurityScopedResource];
  @try {
    NSError *writeError = nil;
    if (![data writeToURL:url options:NSDataWritingAtomic error:&writeError]) {
      reject(@"WRITE_FAILED", writeError.localizedDescription ?: @"Could not update the cloud backup file.", writeError);
      return;
    }
    resolve(@YES);
  } @finally {
    if (accessed) [url stopAccessingSecurityScopedResource];
  }
}

RCT_EXPORT_METHOD(readPersisted:(NSString *)handle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  NSData *bookmarkData = [[NSData alloc] initWithBase64EncodedString:handle options:0];
  if (!bookmarkData) {
    reject(@"BAD_HANDLE", @"Saved cloud backup destination is invalid.", nil);
    return;
  }
  BOOL stale = NO;
  NSError *resolveError = nil;
  NSURL *url = [NSURL URLByResolvingBookmarkData:bookmarkData options:0 relativeToURL:nil bookmarkDataIsStale:&stale error:&resolveError];
  if (!url || resolveError) {
    reject(@"BOOKMARK_FAILED", resolveError.localizedDescription ?: @"Could not open the cloud backup file.", resolveError);
    return;
  }
  BOOL accessed = [url startAccessingSecurityScopedResource];
  @try {
    NSDictionary *values = [url resourceValuesForKeys:@[NSURLFileSizeKey] error:nil];
    NSNumber *fileSize = values[NSURLFileSizeKey];
    if (fileSize && fileSize.unsignedLongLongValue > kChicoryMaxBackupBytes) {
      reject(@"BACKUP_TOO_LARGE", @"Choose a backup file smaller than 64 MiB.", nil);
      return;
    }
    NSError *readError = nil;
    NSData *data = [NSData dataWithContentsOfURL:url options:0 error:&readError];
    if (!data || readError) {
      reject(@"READ_FAILED", readError.localizedDescription ?: @"Could not read the cloud backup file.", readError);
      return;
    }
    resolve([data base64EncodedStringWithOptions:0]);
  } @finally {
    if (accessed) [url stopAccessingSecurityScopedResource];
  }
}

RCT_EXPORT_METHOD(pick:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
{
  UIViewController *presenter = RCTPresentedViewController();
  if (!presenter.view.window || _resolve || presenter.isBeingDismissed) {
    reject(@"PICKER_UNAVAILABLE", @"Could not open the file picker.", nil);
    return;
  }
  UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:@[UTTypeData] asCopy:YES];
  picker.allowsMultipleSelection = NO;
  picker.delegate = self;
  _resolve = resolve;
  _reject = reject;
  _mode = ChicoryPickerModePick;
  _tempExportUrl = nil;
  [presenter presentViewController:picker animated:YES completion:nil];
  picker.presentationController.delegate = self;
}

- (void)presentationControllerDidDismiss:(UIPresentationController *)presentationController
{
  RCTPromiseResolveBlock resolve = _resolve;
  ChicoryPickerMode mode = _mode;
  _resolve = nil;
  _reject = nil;
  [self cleanupTempExport];
  if (resolve) resolve(mode == ChicoryPickerModeSave ? @NO : nil);
}

- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller
{
  RCTPromiseResolveBlock resolve = _resolve;
  ChicoryPickerMode mode = _mode;
  _resolve = nil;
  _reject = nil;
  [self cleanupTempExport];
  if (resolve) resolve(mode == ChicoryPickerModeSave ? @NO : nil);
}

- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls
{
  RCTPromiseResolveBlock resolve = _resolve;
  RCTPromiseRejectBlock reject = _reject;
  ChicoryPickerMode mode = _mode;
  _resolve = nil;
  _reject = nil;
  [self cleanupTempExport];
  if (!resolve) return;
  if (mode == ChicoryPickerModeSave) {
    resolve(@YES);
    return;
  }
  NSURL *url = urls.firstObject;
  if (!url) {
    resolve(nil);
    return;
  }
  if (mode == ChicoryPickerModeCloudDest) {
    BOOL accessed = [url startAccessingSecurityScopedResource];
    NSError *bookmarkError = nil;
    NSData *bookmark = nil;
    @try {
      bookmark = [url bookmarkDataWithOptions:NSURLBookmarkCreationMinimalBookmark includingResourceValuesForKeys:nil relativeToURL:nil error:&bookmarkError];
    } @finally {
      if (accessed) [url stopAccessingSecurityScopedResource];
    }
    if (!bookmark || bookmarkError) {
      reject(@"BOOKMARK_FAILED", bookmarkError.localizedDescription ?: @"Could not save access to the chosen cloud file.", bookmarkError);
      return;
    }
    resolve(@{
      @"handle": [bookmark base64EncodedStringWithOptions:0],
      @"label": url.lastPathComponent ?: @"chicory-cloud-backup.chicory",
    });
    return;
  }
  NSDictionary *values = [url resourceValuesForKeys:@[NSURLFileSizeKey] error:nil];
  NSNumber *fileSize = values[NSURLFileSizeKey];
  if (fileSize && fileSize.unsignedLongLongValue > kChicoryMaxBackupBytes) {
    reject(@"BACKUP_TOO_LARGE", @"Choose a backup file smaller than 64 MiB.", nil);
    return;
  }
  NSError *readError = nil;
  NSData *data = [NSData dataWithContentsOfURL:url options:0 error:&readError];
  if (!data || readError) {
    reject(@"READ_FAILED", readError.localizedDescription ?: @"Could not read the selected backup file.", readError);
    return;
  }
  if (data.length > kChicoryMaxBackupBytes) {
    reject(@"BACKUP_TOO_LARGE", @"Choose a backup file smaller than 64 MiB.", nil);
    return;
  }
  resolve([data base64EncodedStringWithOptions:0]);
}
@end
