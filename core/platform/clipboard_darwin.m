#import <AppKit/AppKit.h>
#import <dispatch/dispatch.h>
#import <stdbool.h>
#import <stdlib.h>
#import <string.h>

static void nectoClipboardOnMain(dispatch_block_t block) {
    if ([NSThread isMainThread]) {
        block();
        return;
    }
    // Wails runs an NSApplication event loop on the main thread, so the main
    // queue is serviced. NSPasteboard access stays on that thread as required
    // by docs/platform.md §2.2.
    dispatch_sync(dispatch_get_main_queue(), block);
}

long nectoClipboardChangeCount(void) {
    __block long result = 0;
    nectoClipboardOnMain(^{
        @autoreleasepool {
            result = (long)[[NSPasteboard generalPasteboard] changeCount];
        }
    });
    return result;
}

char *nectoClipboardRead(long *length, bool *sensitive) {
    *length = 0;
    *sensitive = false;
    __block char *result = NULL;
    __block long resultLength = 0;
    __block bool resultSensitive = false;
    nectoClipboardOnMain(^{
        @autoreleasepool {
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            NSArray<NSPasteboardType> *types = [pb types];
            if (types == nil) {
                return;
            }
            if ([types containsObject:@"org.nspasteboard.ConcealedType"]) {
                resultSensitive = true;
                return;
            }
            NSString *text = [pb stringForType:NSPasteboardTypeString];
            if (text == nil) {
                return;
            }
            NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
            if (data == nil) {
                return;
            }
            NSUInteger n = [data length];
            resultLength = (long)n;
            if (n == 0) {
                return;
            }
            char *buf = (char *)malloc(n);
            if (buf == NULL) {
                return;
            }
            memcpy(buf, [data bytes], n);
            result = buf;
        }
    });
    *length = resultLength;
    *sensitive = resultSensitive;
    return result;
}

void nectoClipboardFree(char *ptr) {
    free(ptr);
}
char *nectoClipboardReadData(const char *type, long *length) {
    *length = 0;
    __block char *result = NULL;
    __block long resultLength = 0;
    nectoClipboardOnMain(^{
        @autoreleasepool {
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            NSString *typeString = [NSString stringWithUTF8String:type];
            if (typeString == nil) return;
            NSData *data = nil;
            if ([typeString isEqualToString:NSPasteboardTypePNG]) {
                data = [pb dataForType:NSPasteboardTypePNG];
                if (data == nil) {
                    NSData *tiff = [pb dataForType:NSPasteboardTypeTIFF];
                    if (tiff != nil) {
                        NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithData:tiff];
                        if (rep != nil) {
                            data = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                        }
                    }
                }
            } else {
                data = [pb dataForType:typeString];
            }
            if (data == nil) return;
            NSUInteger n = [data length];
            if (n == 0 || n > LONG_MAX) return;
            resultLength = (long)n;
            char *buf = (char *)malloc(n);
            if (buf == NULL) return;
            memcpy(buf, [data bytes], n);
            result = buf;
        }
    });
    *length = resultLength;
    return result;
}

bool nectoClipboardWriteData(int kind, const char *bytes, long length) {
    if (length < 0) return false;
    __block bool result = false;
    nectoClipboardOnMain(^{
        @autoreleasepool {
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            NSPasteboardType type = nil;
            switch (kind) {
                case 1: type = NSPasteboardTypeHTML; break;
                case 2: type = NSPasteboardTypeRTF; break;
                case 3: type = NSPasteboardTypePNG; break;
                default: return;
            }
            NSData *data = length == 0
                ? [NSData data]
                : [NSData dataWithBytes:(const void *)bytes length:(NSUInteger)length];
            if (data == nil) return;
            [pb clearContents];
            result = [pb setData:data forType:type] == YES;
        }
    });
    return result;
}


bool nectoClipboardWrite(const char *bytes, long length) {
    __block bool result = false;
    nectoClipboardOnMain(^{
        @autoreleasepool {
            NSString *text = [[NSString alloc] initWithBytes:(const void *)bytes
                                                       length:(NSUInteger)length
                                                     encoding:NSUTF8StringEncoding];
            if (text == nil) {
                return;
            }
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            [pb clearContents];
            result = [pb setString:text forType:NSPasteboardTypeString] == YES;
        }
    });
    return result;
}

// NUL-separated filesystem paths of every file URL on the pasteboard.
char *nectoClipboardReadFiles(long *length) {
    *length = 0;
    __block char *result = NULL;
    __block long resultLength = 0;
    nectoClipboardOnMain(^{
        @autoreleasepool {
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            NSArray<NSURL *> *urls = [pb readObjectsForClasses:@[[NSURL class]]
                options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
            if (urls == nil || urls.count == 0) return;
            NSMutableData *out = [NSMutableData data];
            for (NSURL *url in urls) {
                if (!url.isFileURL) continue;
                NSString *path = url.path;
                if (path == nil) continue;
                NSData *bytes = [path dataUsingEncoding:NSUTF8StringEncoding];
                if (bytes == nil || bytes.length == 0) continue;
                [out appendData:bytes];
                char nul = 0;
                [out appendBytes:&nul length:1];
            }
            if (out.length == 0 || out.length > LONG_MAX) return;
            resultLength = (long)out.length;
            char *buf = (char *)malloc((size_t)out.length);
            if (buf == NULL) return;
            memcpy(buf, out.bytes, out.length);
            result = buf;
        }
    });
    *length = resultLength;
    return result;
}

bool nectoClipboardWriteFiles(const char *bytes, long length) {
    if (length < 0) return false;
    __block bool result = false;
    nectoClipboardOnMain(^{
        @autoreleasepool {
            NSMutableArray<NSURL *> *urls = [NSMutableArray array];
            const char *cursor = bytes;
            const char *end = bytes + length;
            while (cursor < end) {
                const char *nul = memchr(cursor, 0, (size_t)(end - cursor));
                size_t n = nul ? (size_t)(nul - cursor) : (size_t)(end - cursor);
                if (n > 0) {
                    NSString *path = [[NSString alloc] initWithBytes:cursor length:n encoding:NSUTF8StringEncoding];
                    if (path != nil) [urls addObject:[NSURL fileURLWithPath:path]];
                }
                if (!nul) break;
                cursor = nul + 1;
            }
            if (urls.count == 0) return;
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            [pb clearContents];
            result = [pb writeObjects:urls] == YES;
        }
    });
    return result;
}

// ---------------------------------------------------------------
// P2 lazy file clipboard: NSPasteboardItemDataProvider promises.
// The moment a receiving app asks for the file URL, we block until the sync
// engine has materialized the file, then return the URL of the real path.
// ---------------------------------------------------------------

extern char *nectoGoMaterializeFile(long long handle, int index, long *outLen, char **outErr);
static NSString *const nectoLazyMarkerType = @"org.necto.lazy-files";
static NSMutableArray *nectoLazyProviders = nil;

@interface NectoNSPromiseProvider : NSObject <NSPasteboardItemDataProvider>
@property (nonatomic, assign) long long handle;
@property (nonatomic, assign) int index;
@end

@implementation NectoNSPromiseProvider
- (void)pasteboard:(NSPasteboard *)pasteboard item:(NSPasteboardItem *)item provideDataForType:(NSPasteboardType)type {
    if (![type isEqualToString:@"public.file-url"]) {
        return;
    }
    long outLen = 0;
    char *err = NULL;
    char *rawPath = nectoGoMaterializeFile(self.handle, self.index, &outLen, &err);
    if (rawPath == NULL) {
        if (err != NULL) {
            NSLog(@"Necto lazy file materialize failed: %s", err);
            free(err);
        }
        return;
    }
    NSString *path = [NSString stringWithUTF8String:rawPath];
    free(rawPath);
    if (path == nil) return;
    NSURL *url = [NSURL fileURLWithPath:path];
    NSString *absolute = [url absoluteString];
    NSData *data = [absolute dataUsingEncoding:NSUTF8StringEncoding];
    if (data != nil) {
        [item setData:data forType:type];
    }
}
@end

bool nectoClipboardWriteLazyFiles(const char *names, long length, long long handle) {
    if (length <= 0) return false;
    __block bool result = false;
    nectoClipboardOnMain(^{
        @autoreleasepool {
            if (nectoLazyProviders == nil) {
                nectoLazyProviders = [[NSMutableArray alloc] init];
            }
            [nectoLazyProviders removeAllObjects];
            NSMutableArray<NSPasteboardItem *> *items = [NSMutableArray array];
            const char *cursor = names;
            const char *end = names + length;
            int index = 0;
            while (cursor < end) {
                const char *nul = memchr(cursor, 0, (size_t)(end - cursor));
                size_t n = nul ? (size_t)(nul - cursor) : (size_t)(end - cursor);
                if (n > 0) {
                    NSString *name = [[NSString alloc] initWithBytes:cursor length:n encoding:NSUTF8StringEncoding];
                    NSPasteboardItem *item = [[NSPasteboardItem alloc] init];
                    NectoNSPromiseProvider *provider = [[NectoNSPromiseProvider alloc] init];
                    provider.handle = handle;
                    provider.index = index;
                    [nectoLazyProviders addObject:provider];
                    [item setDataProvider:provider forTypes:@[@"public.file-url"]];
                    [item setData:[[NSData alloc] init] forType:nectoLazyMarkerType];
                    if (name != nil) {
                        [item setString:name forType:NSPasteboardTypeString];
                    }
                    [items addObject:item];
                    index++;
                }
                if (!nul) break;
                cursor = nul + 1;
            }
            if (items.count == 0) return;
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            [pb clearContents];
            result = [pb writeObjects:items] == YES;
        }
    });
    return result;
}

bool nectoClipboardIsLazy(void) {
    __block bool result = false;
    nectoClipboardOnMain(^{
        @autoreleasepool {
            NSArray<NSPasteboardType> *types = [[NSPasteboard generalPasteboard] types];
            result = [types containsObject:nectoLazyMarkerType];
        }
    });
    return result;
}
