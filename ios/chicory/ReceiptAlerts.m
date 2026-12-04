#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(ChicoryReceiptAlerts, NSObject)
RCT_EXTERN_METHOD(read:(NSString *)scope resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(enable:(NSString *)scope vapid:(NSString *)vapid resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(resume:(NSString *)scope vapid:(NSString *)vapid resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(disable:(NSString *)scope pending:(BOOL)pending resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(acknowledge:(NSString *)scope resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
@end

#import <React/RCTEventEmitter.h>

@interface ChicoryReceiptEvents : RCTEventEmitter
@end

@implementation ChicoryReceiptEvents
RCT_EXPORT_MODULE()

- (NSArray<NSString *> *)supportedEvents { return @[@"ChicoryReceiptChanged"]; }
- (void)startObserving {
  [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(receiptChanged:)
      name:@"ChicoryReceiptChanged" object:nil];
}
- (void)stopObserving { [[NSNotificationCenter defaultCenter] removeObserver:self]; }
- (void)receiptChanged:(NSNotification *)note {
  [self sendEventWithName:@"ChicoryReceiptChanged" body:nil];
}
@end
