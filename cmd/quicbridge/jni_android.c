// Hand-written JNI surface for the Android React Native module.
//
// This file is compiled only for Android (the host build sees an empty
// translation unit). It is deliberately mechanical: it converts Java strings
// and byte arrays and calls the ten C ABI functions in exports.go. No necto
// protocol logic lives here or in Kotlin.
#if defined(__ANDROID__)

#include <jni.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern int nectoQuicListen(char *addr, char *alpn, uint64_t *outListener, char **outAddr, char **errOut);
extern int nectoQuicAccept(uint64_t listener, int timeoutMs, uint64_t *outConn, char **errOut);
extern int nectoQuicDial(char *addr, char *alpn, int timeoutMs, uint64_t *outConn, char **errOut);
extern int nectoQuicOpenStream(uint64_t conn, uint64_t *outStream, char **errOut);
extern int nectoQuicAcceptStream(uint64_t conn, int timeoutMs, uint64_t *outStream, char **errOut);
extern int nectoQuicRead(uint64_t stream, uint8_t *buf, int maxLen, char **errOut);
extern int nectoQuicWrite(uint64_t stream, uint8_t *buf, int length, char **errOut);
extern int nectoQuicExportKeyingMaterial(uint64_t conn, char *label, int length, uint8_t *outBuf, char **errOut);
extern int nectoQuicClose(uint64_t handle);
extern void nectoQuicCloseAll(void);
extern void nectoQuicFreeString(char *value);
extern int nectoFileHash(char *path, uint64_t *outSize, char **outHash, char **errOut);
extern int nectoFileOpen(char *path, char *fileKeyB64, char *contentIDB64, char *transferIDB64,
                         uint64_t *outHandle, uint64_t *outSize, char **errOut);
extern int nectoFileNext(uint64_t handle, char **outJSON, char **errOut);
extern int nectoFileFinish(uint64_t handle, char *name, char *mime, uint32_t epoch,
                           int64_t createdAtMs, char **outJSON, char **errOut);
extern int nectoFileClose(uint64_t handle);
extern int nectoFileUpload(uint64_t handle, uint64_t stream, char *sendKeyB64, int direction,
                           uint32_t *outChunks, uint64_t *outBytes, char **errOut);
extern int nectoFileCancelUpload(uint64_t handle);
extern int nectoFileUploadProgress(uint64_t handle, uint32_t *outChunks,
                                   uint64_t *outBytes, char **errOut);
extern int nectoChunkOpen(char *fileKeyB64, char *contentIDB64, uint32_t index,
                          uint64_t offset, char *ciphertextB64, char *cidB64,
                          uint32_t plainLen, char **outPlain, char **errOut);
extern int nectoFrameOpenPayload(char *keyB64, uint32_t direction, uint32_t type,
                                 uint32_t flags, char *payloadB64,
                                 char **outPlain, char **errOut);
extern int nectoRecvOpen(char *dir, char *transferIDB64, char *manifestB64,
                         char *fileKeyB64, char *contentIDB64,
                         char **outJSON, char **errOut);
extern int nectoTransferRequest(char *method, char *payload, char **outJSON, char **errOut);
extern int nectoRecvChunk(char *payloadB64, char **outJSON, char **errOut);
extern int nectoRecvClose(uint64_t handle, char **errOut);
extern int nectoRecvBlobChunk(char *keyB64, uint32_t direction, uint32_t type,
                              uint32_t flags, char *payloadB64, char **outJSON,
                              char **errOut);
extern int nectoFrameReaderInit(uint64_t stream, char *initialB64, char **errOut);
extern int nectoFrameReaderNext(uint64_t stream, char *keyB64, uint32_t direction,
                                char **outJSON, char **errOut);
extern void nectoFrameReaderClose(uint64_t stream);

static void bridgeThrow(JNIEnv *env, const char *fallback, char *err) {
  // ThrowNew leaves a pending Java exception. With CheckJNI, making another
  // JNI call (such as NewByteArray) before returning aborts the process.
  if ((*env)->ExceptionCheck(env)) {
    if (err != NULL) {
      nectoQuicFreeString(err);
    }
    return;
  }
  const char *message = err != NULL ? err : fallback;
  jclass cls = (*env)->FindClass(env, "java/lang/IllegalStateException");
  if (cls != NULL) {
    (*env)->ThrowNew(env, cls, message);
  }
  if (err != NULL) {
    nectoQuicFreeString(err);
  }
}

static char *bridgeCopyJString(JNIEnv *env, jstring value) {
  if (value == NULL) {
    return NULL;
  }
  const char *chars = (*env)->GetStringUTFChars(env, value, NULL);
  if (chars == NULL) {
    return NULL;
  }
  size_t length = strlen(chars);
  char *copy = (char *)malloc(length + 1);
  if (copy != NULL) {
    memcpy(copy, chars, length + 1);
  }
  (*env)->ReleaseStringUTFChars(env, value, chars);
  return copy;
}

static jbyteArray bridgeByteArray(JNIEnv *env, const uint8_t *data, int length) {
  if (length < 0 || (*env)->ExceptionCheck(env)) {
    return NULL;
  }
  jbyteArray out = (*env)->NewByteArray(env, (jsize)length);
  if (out != NULL && length > 0) {
    (*env)->SetByteArrayRegion(env, out, 0, (jsize)length, (const jbyte *)data);
  }
  return out;
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeListen(
    JNIEnv *env, jclass clazz, jstring addrValue, jstring alpnValue) {
  (void)clazz;
  char *addr = bridgeCopyJString(env, addrValue);
  char *alpn = bridgeCopyJString(env, alpnValue);
  uint64_t listener = 0;
  char *bound = NULL;
  char *err = NULL;
  int rc = -1;
  if (addr != NULL && alpn != NULL) {
    rc = nectoQuicListen(addr, alpn, &listener, &bound, &err);
  }
  free(addr);
  free(alpn);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: listen failed", err);
    if (bound != NULL) nectoQuicFreeString(bound);
    return NULL;
  }
  size_t capacity = 32 + (bound != NULL ? strlen(bound) : 0) + 1;
  char *result = (char *)malloc(capacity);
  jstring output = NULL;
  if (result != NULL) {
    snprintf(result, capacity, "%llu\n%s", (unsigned long long)listener, bound != NULL ? bound : "");
    output = (*env)->NewStringUTF(env, result);
    free(result);
  }
  if (bound != NULL) nectoQuicFreeString(bound);
  if (output == NULL) {
    bridgeThrow(env, "quicbridge: listen returned no address", NULL);
  }
  return output;
}

JNIEXPORT jlong JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeAccept(
    JNIEnv *env, jclass clazz, jlong listener, jint timeoutMs) {
  (void)clazz;
  uint64_t conn = 0;
  char *err = NULL;
  if (nectoQuicAccept((uint64_t)listener, (int)timeoutMs, &conn, &err) != 0) {
    bridgeThrow(env, "quicbridge: accept failed", err);
    return 0;
  }
  return (jlong)conn;
}

JNIEXPORT jlong JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeDial(
    JNIEnv *env, jclass clazz, jstring addrValue, jstring alpnValue, jint timeoutMs) {
  (void)clazz;
  char *addr = bridgeCopyJString(env, addrValue);
  char *alpn = bridgeCopyJString(env, alpnValue);
  uint64_t conn = 0;
  char *err = NULL;
  int rc = -1;
  if (addr != NULL && alpn != NULL) {
    rc = nectoQuicDial(addr, alpn, (int)timeoutMs, &conn, &err);
  }
  free(addr);
  free(alpn);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: dial failed", err);
    return 0;
  }
  return (jlong)conn;
}

JNIEXPORT jlong JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeOpenStream(
    JNIEnv *env, jclass clazz, jlong conn) {
  (void)clazz;
  uint64_t stream = 0;
  char *err = NULL;
  if (nectoQuicOpenStream((uint64_t)conn, &stream, &err) != 0) {
    bridgeThrow(env, "quicbridge: openStream failed", err);
    return 0;
  }
  return (jlong)stream;
}

JNIEXPORT jlong JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeAcceptStream(
    JNIEnv *env, jclass clazz, jlong conn, jint timeoutMs) {
  (void)clazz;
  uint64_t stream = 0;
  char *err = NULL;
  if (nectoQuicAcceptStream((uint64_t)conn, (int)timeoutMs, &stream, &err) != 0) {
    bridgeThrow(env, "quicbridge: acceptStream failed", err);
    return 0;
  }
  return (jlong)stream;
}

JNIEXPORT jbyteArray JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeRead(
    JNIEnv *env, jclass clazz, jlong stream, jint maxLen) {
  (void)clazz;
  if (maxLen <= 0 || maxLen > (16 << 20)) {
    bridgeThrow(env, "quicbridge: invalid read size", NULL);
    return NULL;
  }
  uint8_t *buffer = (uint8_t *)malloc((size_t)maxLen);
  if (buffer == NULL) {
    bridgeThrow(env, "quicbridge: out of memory", NULL);
    return NULL;
  }
  char *err = NULL;
  int n = nectoQuicRead((uint64_t)stream, buffer, (int)maxLen, &err);
  if (n < 0) {
    free(buffer);
    bridgeThrow(env, "quicbridge: read failed", err);
    return NULL;
  }
  jbyteArray out = bridgeByteArray(env, buffer, n);
  free(buffer);
  return out;
}

JNIEXPORT void JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeWrite(
    JNIEnv *env, jclass clazz, jlong stream, jbyteArray data) {
  (void)clazz;
  if (data == NULL) {
    bridgeThrow(env, "quicbridge: write data is null", NULL);
    return;
  }
  jsize length = (*env)->GetArrayLength(env, data);
  jbyte *bytes = (*env)->GetByteArrayElements(env, data, NULL);
  if (bytes == NULL) {
    bridgeThrow(env, "quicbridge: could not access write data", NULL);
    return;
  }
  char *err = NULL;
  int written = nectoQuicWrite((uint64_t)stream, (uint8_t *)bytes, (int)length, &err);
  (*env)->ReleaseByteArrayElements(env, data, bytes, JNI_ABORT);
  if (written < 0) {
    bridgeThrow(env, "quicbridge: write failed", err);
  } else if (written != (int)length) {
    if (err != NULL) nectoQuicFreeString(err);
    bridgeThrow(env, "quicbridge: short write", NULL);
  }
}

JNIEXPORT jbyteArray JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeExportKeyingMaterial(
    JNIEnv *env, jclass clazz, jlong conn, jstring labelValue, jint length) {
  (void)clazz;
  if (length <= 0 || length > 1024) {
    bridgeThrow(env, "quicbridge: invalid exporter length", NULL);
    return NULL;
  }
  char *label = bridgeCopyJString(env, labelValue);
  if (label == NULL) {
    bridgeThrow(env, "quicbridge: missing exporter label", NULL);
    return NULL;
  }
  uint8_t *out = (uint8_t *)malloc((size_t)length);
  if (out == NULL) {
    free(label);
    bridgeThrow(env, "quicbridge: out of memory", NULL);
    return NULL;
  }
  char *err = NULL;
  int n = nectoQuicExportKeyingMaterial((uint64_t)conn, label, (int)length, out, &err);
  free(label);
  if (n < 0) {
    free(out);
    bridgeThrow(env, "quicbridge: exporter failed", err);
    return NULL;
  }
  jbyteArray result = bridgeByteArray(env, out, n);
  free(out);
  return result;
}

JNIEXPORT void JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeClose(
    JNIEnv *env, jclass clazz, jlong handle) {
  (void)env;
  (void)clazz;
  nectoQuicClose((uint64_t)handle);
}

// The JS runtime that owns every bridge handle is gone after a reload. Close
// all listeners/connections/streams so they cannot keep accepting connections
// that no JavaScript code will ever answer.
JNIEXPORT void JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeCloseAll(
    JNIEnv *env, jclass clazz) {
  (void)env;
  (void)clazz;
  nectoQuicCloseAll();
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFileHash(
    JNIEnv *env, jclass clazz, jstring pathValue) {
  (void)clazz;
  char *path = bridgeCopyJString(env, pathValue);
  uint64_t size = 0;
  char *hash = NULL;
  char *err = NULL;
  int rc = -1;
  if (path != NULL) {
    rc = nectoFileHash(path, &size, &hash, &err);
  } else {
    bridgeThrow(env, "quicbridge: file hash requires a path", NULL);
  }
  free(path);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: file hash failed", err);
    return NULL;
  }
  char buffer[128];
  snprintf(buffer, sizeof(buffer), "%s\n%llu", hash, (unsigned long long)size);
  jstring out = (*env)->NewStringUTF(env, buffer);
  nectoQuicFreeString(hash);
  return out;
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFileOpen(
    JNIEnv *env, jclass clazz, jstring pathValue, jstring fileKeyValue,
    jstring contentIdValue, jstring transferIDValue) {
  (void)clazz;
  char *path = bridgeCopyJString(env, pathValue);
  char *fileKey = bridgeCopyJString(env, fileKeyValue);
  char *contentId = bridgeCopyJString(env, contentIdValue);
  char *transferID = bridgeCopyJString(env, transferIDValue);
  uint64_t handle = 0;
  uint64_t size = 0;
  char *err = NULL;
  int rc = -1;
  if (path != NULL && fileKey != NULL && contentId != NULL && transferID != NULL) {
    rc = nectoFileOpen(path, fileKey, contentId, transferID, &handle, &size, &err);
  } else {
    bridgeThrow(env, "quicbridge: file open requires path and keys", NULL);
  }
  free(path);
  free(fileKey);
  free(contentId);
  free(transferID);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: file open failed", err);
    return NULL;
  }
  char buffer[64];
  snprintf(buffer, sizeof(buffer), "%llu\n%llu",
           (unsigned long long)handle, (unsigned long long)size);
  return (*env)->NewStringUTF(env, buffer);
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFileNext(
    JNIEnv *env, jclass clazz, jlong handle) {
  (void)clazz;
  char *result = NULL;
  char *err = NULL;
  if (nectoFileNext((uint64_t)handle, &result, &err) != 0) {
    bridgeThrow(env, "quicbridge: file next failed", err);
    return NULL;
  }
  if (result == NULL) {
    return NULL;
  }
  jstring out = (*env)->NewStringUTF(env, result);
  nectoQuicFreeString(result);
  return out;
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFileFinish(
    JNIEnv *env, jclass clazz, jlong handle, jstring nameValue, jstring mimeValue,
    jint epoch, jlong createdAtMs) {
  (void)clazz;
  char *name = bridgeCopyJString(env, nameValue);
  char *mime = bridgeCopyJString(env, mimeValue);
  char *result = NULL;
  char *err = NULL;
  int rc = -1;
  if (name != NULL && mime != NULL) {
    rc = nectoFileFinish((uint64_t)handle, name, mime, (uint32_t)epoch,
                         (int64_t)createdAtMs, &result, &err);
  } else {
    bridgeThrow(env, "quicbridge: file finish requires name and mime", NULL);
  }
  free(name);
  free(mime);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: file finish failed", err);
    return NULL;
  }
  jstring out = (*env)->NewStringUTF(env, result);
  nectoQuicFreeString(result);
  return out;
}

JNIEXPORT void JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFileClose(
    JNIEnv *env, jclass clazz, jlong handle) {
  (void)clazz;
  if (nectoFileClose((uint64_t)handle) != 0) {
    bridgeThrow(env, "quicbridge: file close failed", NULL);
  }
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFileUpload(
    JNIEnv *env, jclass clazz, jlong handle, jlong stream, jstring sendKeyValue,
    jint direction) {
  (void)clazz;
  char *sendKey = bridgeCopyJString(env, sendKeyValue);
  uint32_t chunks = 0;
  uint64_t uploadedBytes = 0;
  char *err = NULL;
  int rc = -1;
  if (sendKey != NULL) {
    rc = nectoFileUpload((uint64_t)handle, (uint64_t)stream, sendKey, (int)direction,
                         &chunks, &uploadedBytes, &err);
  } else {
    bridgeThrow(env, "quicbridge: file upload requires a session key", NULL);
  }
  free(sendKey);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: file upload failed", err);
    return NULL;
  }
  char buffer[64];
  snprintf(buffer, sizeof(buffer), "%u\n%llu",
           (unsigned)chunks, (unsigned long long)uploadedBytes);
  return (*env)->NewStringUTF(env, buffer);
}

JNIEXPORT void JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFileCancelUpload(
    JNIEnv *env, jclass clazz, jlong handle) {
  (void)clazz;
  if (nectoFileCancelUpload((uint64_t)handle) != 0) {
    bridgeThrow(env, "quicbridge: file upload cancel failed", NULL);
  }
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFileUploadProgress(
    JNIEnv *env, jclass clazz, jlong handle) {
  (void)clazz;
  uint32_t chunks = 0;
  uint64_t uploadedBytes = 0;
  char *err = NULL;
  if (nectoFileUploadProgress((uint64_t)handle, &chunks, &uploadedBytes, &err) != 0) {
    bridgeThrow(env, "quicbridge: file upload progress failed", err);
    return NULL;
  }
  char buffer[64];
  snprintf(buffer, sizeof(buffer), "%u\n%llu",
           (unsigned)chunks, (unsigned long long)uploadedBytes);
  return (*env)->NewStringUTF(env, buffer);
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeChunkOpen(
    JNIEnv *env, jclass clazz, jstring fileKeyValue, jstring contentIDValue,
    jint index, jlong offset, jstring ciphertextValue, jstring cidValue, jint plainLen) {
  (void)clazz;
  char *fileKey = bridgeCopyJString(env, fileKeyValue);
  char *contentID = bridgeCopyJString(env, contentIDValue);
  char *ciphertext = bridgeCopyJString(env, ciphertextValue);
  char *cid = bridgeCopyJString(env, cidValue);
  char *plain = NULL;
  char *err = NULL;
  int rc = -1;
  if (fileKey != NULL && contentID != NULL && ciphertext != NULL && cid != NULL) {
    rc = nectoChunkOpen(
        fileKey, contentID, (uint32_t)index, (uint64_t)offset,
        ciphertext, cid, (uint32_t)plainLen, &plain, &err);
  } else {
    bridgeThrow(env, "quicbridge: chunk open requires ciphertext and cid", NULL);
  }
  free(fileKey);
  free(contentID);
  free(ciphertext);
  free(cid);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: chunk open failed", err);
    return NULL;
  }
  jstring out = (*env)->NewStringUTF(env, plain);
  nectoQuicFreeString(plain);
  return out;
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFrameOpenPayload(
    JNIEnv *env, jclass clazz, jstring keyValue, jint direction, jint type,
    jint flags, jstring payloadValue) {
  (void)clazz;
  char *key = bridgeCopyJString(env, keyValue);
  char *payload = bridgeCopyJString(env, payloadValue);
  char *plain = NULL;
  char *err = NULL;
  int rc = -1;
  if (key != NULL && payload != NULL) {
    rc = nectoFrameOpenPayload(
        key, (uint32_t)direction, (uint32_t)type, (uint32_t)flags, payload, &plain, &err);
  } else {
    bridgeThrow(env, "quicbridge: frame open requires a key and payload", NULL);
  }
  free(key);
  free(payload);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: frame open failed", err);
    return NULL;
  }
  jstring out = (*env)->NewStringUTF(env, plain);
  nectoQuicFreeString(plain);
  return out;
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeReceiveOpen(
    JNIEnv *env, jclass clazz, jstring dirValue, jstring transferIDValue,
    jstring fileKeyValue, jstring contentIDValue, jstring manifestValue) {
  (void)clazz;
  char *dir = bridgeCopyJString(env, dirValue);
  char *transferID = bridgeCopyJString(env, transferIDValue);
  char *fileKey = bridgeCopyJString(env, fileKeyValue);
  char *contentID = bridgeCopyJString(env, contentIDValue);
  char *manifest = bridgeCopyJString(env, manifestValue);
  char *result = NULL;
  char *err = NULL;
  int rc = -1;
  if (dir != NULL && transferID != NULL && fileKey != NULL && contentID != NULL && manifest != NULL) {
    rc = nectoRecvOpen(dir, transferID, manifest, fileKey, contentID, &result, &err);
  } else {
    bridgeThrow(env, "quicbridge: receive open requires dir and keys", NULL);
  }
  free(dir);
  free(transferID);
  free(fileKey);
  free(contentID);
  free(manifest);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: receive open failed", err);
    return NULL;
  }
  jstring out = (*env)->NewStringUTF(env, result);
  nectoQuicFreeString(result);
  return out;
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeTransferRequest(
    JNIEnv *env, jclass clazz, jstring methodValue, jstring payloadValue) {
  (void)clazz;
  char *method = bridgeCopyJString(env, methodValue);
  char *payload = bridgeCopyJString(env, payloadValue);
  char *result = NULL;
  char *err = NULL;
  int rc = -1;
  if (method != NULL && payload != NULL) {
    rc = nectoTransferRequest(method, payload, &result, &err);
  } else {
    bridgeThrow(env, "quicbridge: transfer request requires method and payload", NULL);
  }
  free(method);
  free(payload);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: transfer request failed", err);
    return NULL;
  }
  jstring out = (*env)->NewStringUTF(env, result);
  nectoQuicFreeString(result);
  return out;
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeReceiveChunk(
    JNIEnv *env, jclass clazz, jstring payloadValue) {
  (void)clazz;
  char *payload = bridgeCopyJString(env, payloadValue);
  char *result = NULL;
  char *err = NULL;
  int rc = -1;
  if (payload != NULL) {
    rc = nectoRecvChunk(payload, &result, &err);
  } else {
    bridgeThrow(env, "quicbridge: receive chunk requires a payload", NULL);
  }
  free(payload);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: receive chunk failed", err);
    return NULL;
  }
  if (result == NULL) {
    return NULL;
  }
  jstring out = (*env)->NewStringUTF(env, result);
  nectoQuicFreeString(result);
  return out;
}

JNIEXPORT void JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeReceiveClose(
    JNIEnv *env, jclass clazz, jlong handle) {
  (void)clazz;
  char *err = NULL;
  if (nectoRecvClose((uint64_t)handle, &err) != 0) {
    bridgeThrow(env, "quicbridge: receive close failed", err);
  }
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeReceiveBlobChunk(
    JNIEnv *env, jclass clazz, jstring keyValue, jint direction, jint type,
    jint flags, jstring payloadValue) {
  (void)clazz;
  char *key = bridgeCopyJString(env, keyValue);
  char *payload = bridgeCopyJString(env, payloadValue);
  char *result = NULL;
  char *err = NULL;
  int rc = -1;
  if (key != NULL && payload != NULL) {
    rc = nectoRecvBlobChunk(
        key, (uint32_t)direction, (uint32_t)type, (uint32_t)flags,
        payload, &result, &err);
  } else {
    bridgeThrow(env, "quicbridge: receive blob chunk requires a key and payload", NULL);
  }
  free(key);
  free(payload);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: receive blob chunk failed", err);
    return NULL;
  }
  jstring out = (*env)->NewStringUTF(env, result);
  nectoQuicFreeString(result);
  return out;
}

JNIEXPORT void JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFrameReaderInit(
    JNIEnv *env, jclass clazz, jlong stream, jstring initialValue) {
  (void)clazz;
  char *initial = bridgeCopyJString(env, initialValue);
  char *err = NULL;
  if (initial == NULL) {
    bridgeThrow(env, "quicbridge: frame reader init requires initial bytes", NULL);
    return;
  }
  int rc = nectoFrameReaderInit((uint64_t)stream, initial, &err);
  free(initial);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: frame reader init failed", err);
  }
}

JNIEXPORT jstring JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFrameReaderNext(
    JNIEnv *env, jclass clazz, jlong stream, jstring keyValue, jint direction) {
  (void)clazz;
  char *key = bridgeCopyJString(env, keyValue);
  char *result = NULL;
  char *err = NULL;
  int rc = -1;
  if (key == NULL) {
    bridgeThrow(env, "quicbridge: frame reader next requires a key", NULL);
  } else {
    rc = nectoFrameReaderNext(
        (uint64_t)stream, key, (uint32_t)direction, &result, &err);
  }
  free(key);
  if (rc != 0) {
    bridgeThrow(env, "quicbridge: frame reader next failed", err);
    return NULL;
  }
  jstring out = (*env)->NewStringUTF(env, result);
  nectoQuicFreeString(result);
  return out;
}

JNIEXPORT void JNICALL
Java_com_necto_mobile_quicbridge_QuicBridgeNative_nativeFrameReaderClose(
    JNIEnv *env, jclass clazz, jlong stream) {
  (void)env;
  (void)clazz;
  nectoFrameReaderClose((uint64_t)stream);
}

#endif
