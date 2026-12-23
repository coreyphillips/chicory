#import <UIKit/UIKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTUtils.h>

static const NSUInteger kChicoryMaxBackupBytes = 64 * 1024 * 1024;

// OS Files document picker for passphrase-encrypted .chicory backups.
// Works with iCloud Drive, On My iPhone, Nextcloud, Google Drive, or any Files
// provider without cloud SDKs or extra entitlements.
@interface ChicoryBackupFile : NSObject <RCTBridgeModule, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate>
@end

@implementation ChicoryBackupFile {
  RCTPromiseResolveBlock _resolve;
  RCTPromiseRejectBlock _reject;
  BOOL _isExport;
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
  _isExport = YES;
  _tempExportUrl = tempUrl;
  [presenter presentViewController:picker animated:YES completion:nil];
  picker.presentationController.delegate = self;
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
  _isExport = NO;
  _tempExportUrl = nil;
  [presenter presentViewController:picker animated:YES completion:nil];
  picker.presentationController.delegate = self;
}

- (void)presentationControllerDidDismiss:(UIPresentationController *)presentationController
{
  RCTPromiseResolveBlock resolve = _resolve;
  BOOL wasExport = _isExport;
  _resolve = nil;
  _reject = nil;
  [self cleanupTempExport];
  if (resolve) resolve(wasExport ? @NO : nil);
}

- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller
{
  RCTPromiseResolveBlock resolve = _resolve;
  BOOL wasExport = _isExport;
  _resolve = nil;
  _reject = nil;
  [self cleanupTempExport];
  if (resolve) resolve(wasExport ? @NO : nil);
}

- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls
{
  RCTPromiseResolveBlock resolve = _resolve;
  RCTPromiseRejectBlock reject = _reject;
  BOOL wasExport = _isExport;
  _resolve = nil;
  _reject = nil;
  [self cleanupTempExport];
  if (!resolve) return;
  if (wasExport) {
    resolve(@YES);
    return;
  }
  NSURL *url = urls.firstObject;
  if (!url) {
    resolve(nil);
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
