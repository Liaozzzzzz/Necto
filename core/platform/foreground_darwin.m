#import <AppKit/AppKit.h>
#import <dispatch/dispatch.h>
#import <stdlib.h>
#import <string.h>

static NSString *const nectoForegroundUnused = @"";

char *nectoForegroundAppNames(void) {
    __block char *result = NULL;
    dispatch_block_t read = ^{
        @autoreleasepool {
            NSRunningApplication *app = [[NSWorkspace sharedWorkspace] frontmostApplication];
            if (app == nil) return;
            NSMutableOrderedSet<NSString *> *names = [NSMutableOrderedSet orderedSet];
            if (app.localizedName.length > 0) [names addObject:app.localizedName];
            NSString *exe = app.executableURL.lastPathComponent;
            if (exe.length > 0) [names addObject:exe];
            if (app.bundleIdentifier.length > 0) [names addObject:app.bundleIdentifier];
            NSString *joined = [[names array] componentsJoinedByString:@"\n"];
            if (joined.length == 0) return;
            const char *utf8 = [joined UTF8String];
            if (utf8 == NULL) return;
            result = strdup(utf8);
        }
    };
    // The watcher runs on a background goroutine and test goroutines do not
    // pump a CF/NS run loop. NSWorkspace's frontmostApplication lookup is
    // safe to query without holding the main thread (unlike NSPasteboard).
    read();
    return result;
}
