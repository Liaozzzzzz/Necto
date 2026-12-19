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
extern void nectoQuicFreeString(char *value);

static void bridgeThrow(JNIEnv *env, const char *fallback, char *err) {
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
    return bridgeByteArray(env, NULL, 0);
  }
  uint8_t *buffer = (uint8_t *)malloc((size_t)maxLen);
  if (buffer == NULL) {
    bridgeThrow(env, "quicbridge: out of memory", NULL);
    return bridgeByteArray(env, NULL, 0);
  }
  char *err = NULL;
  int n = nectoQuicRead((uint64_t)stream, buffer, (int)maxLen, &err);
  if (n < 0) {
    bridgeThrow(env, "quicbridge: read failed", err);
    free(buffer);
    return bridgeByteArray(env, NULL, 0);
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
    return bridgeByteArray(env, NULL, 0);
  }
  char *label = bridgeCopyJString(env, labelValue);
  if (label == NULL) {
    bridgeThrow(env, "quicbridge: missing exporter label", NULL);
    return bridgeByteArray(env, NULL, 0);
  }
  uint8_t *out = (uint8_t *)malloc((size_t)length);
  if (out == NULL) {
    free(label);
    bridgeThrow(env, "quicbridge: out of memory", NULL);
    return bridgeByteArray(env, NULL, 0);
  }
  char *err = NULL;
  int n = nectoQuicExportKeyingMaterial((uint64_t)conn, label, (int)length, out, &err);
  free(label);
  if (n < 0) {
    bridgeThrow(env, "quicbridge: exporter failed", err);
    free(out);
    return bridgeByteArray(env, NULL, 0);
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

#endif
