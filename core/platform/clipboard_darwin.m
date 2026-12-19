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
