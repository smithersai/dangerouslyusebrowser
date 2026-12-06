#include <node_api.h>
#include <atomic>
#include <cmath>
#include <memory>
#include <string>
#include <thread>
#include "dub.h"
#include "dub_limits.h"

namespace {
struct Call {
  napi_async_work work{};
  napi_deferred deferred{};
  std::string path;
  std::string request;
  unsigned timeout = 30000;
  char* output = nullptr;
  size_t size = 0;
  char* error = nullptr;
  ~Call() { dub_free(output); dub_free(error); }
};
bool ReadString(napi_env env, napi_value value, std::string& out) {
  napi_valuetype type;
  if (napi_typeof(env, value, &type) != napi_ok || type != napi_string) return false;
  size_t size;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok || size > dub_limits::kMaxMessage) return false;
  out.resize(dub_limits::FrameBufferSize(size));
  if (napi_get_value_string_utf8(env, value, out.data(), out.size(), &size) != napi_ok) return false;
  out.resize(size);
  return out.find('\0') == std::string::npos;
}
void Execute(napi_env, void* data) {
  auto& c = *static_cast<Call*>(data);
  dub_call(c.path.c_str(), c.request.data(), c.request.size(), c.timeout, &c.output, &c.size, &c.error);
}
void Complete(napi_env env, napi_status status, void* data) {
  std::unique_ptr<Call> c(static_cast<Call*>(data));
  napi_value value;
  if (status != napi_ok || c->error || !c->output) {
    const char* message = c->error ? c->error : "Dub native request cancelled";
    napi_value text;
    napi_create_string_utf8(env, message, NAPI_AUTO_LENGTH, &text);
    napi_create_error(env, nullptr, text, &value);
    napi_reject_deferred(env, c->deferred, value);
  } else {
    napi_create_string_utf8(env, c->output, c->size, &value);
    napi_resolve_deferred(env, c->deferred, value);
  }
  napi_delete_async_work(env, c->work);
}
napi_value Request(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value argv[3];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  auto call = std::make_unique<Call>();
  if (argc < 2 || !ReadString(env, argv[0], call->path) || !ReadString(env, argv[1], call->request)) {
    napi_throw_type_error(env, nullptr, "request(socketPath, json, timeoutMs) requires strings without NUL bytes (max 16 MiB)"); return nullptr;
  }
  if (argc == 3) {
    double timeout;
    if (napi_get_value_double(env, argv[2], &timeout) != napi_ok || !dub_limits::TimeoutNumberValid(timeout)) {
      napi_throw_range_error(env, nullptr, "timeoutMs must be an integer between 1 and 300000"); return nullptr;
    }
    call->timeout = static_cast<unsigned>(timeout);
  }
  napi_value promise, name;
  if (napi_create_promise(env, &call->deferred, &promise) != napi_ok ||
      napi_create_string_utf8(env, "dub.request", NAPI_AUTO_LENGTH, &name) != napi_ok ||
      napi_create_async_work(env, nullptr, name, Execute, Complete, call.get(), &call->work) != napi_ok) {
    napi_throw_error(env, nullptr, "Cannot create Dub native work"); return nullptr;
  }
  if (napi_queue_async_work(env, call->work) != napi_ok) {
    napi_delete_async_work(env, call->work);
    napi_throw_error(env, nullptr, "Cannot queue Dub native work"); return nullptr;
  }
  call.release();
  return promise;
}

struct StreamEventPayload {
  bool closed = false;
  std::string message;
  std::string error;
};

// Lifetime protocol for one event stream.
//
// Three owners hold a SharedStream reference: the JS stream object, its close()
// function, and the threadsafe function (tsfn) finalizer. The reader thread
// borrows the handle; it is always joined (by Stop or OnTsfnFinalized, both on
// the JS thread) before the last reference can drop.
//
// The tsfn has a thread count of one. Exactly one release ever happens:
//   - the reader releases it when the stream ends on its own, or
//   - Stop() aborts it when JS closes the stream, or
//   - Node closes it at environment teardown, and OnTsfnFinalized records that.
// After Node finalizes the tsfn it is freed, so nothing may touch it again.
struct StreamHandle {
  dub_stream_t* stream = nullptr;
  napi_threadsafe_function tsfn = nullptr;
  std::thread reader;
  std::atomic<bool> closed{false};
  std::atomic<bool> tsfn_released{false};
  std::atomic<int> js_refs{0};

  void ReleaseTsfn(napi_threadsafe_function_release_mode mode) {
    if (tsfn && !tsfn_released.exchange(true)) napi_release_threadsafe_function(tsfn, mode);
  }

  // JS thread only. Wakes the reader out of its socket poll and waits for it.
  void Join() {
    closed.store(true);
    if (stream) dub_stream_cancel(stream);
    if (reader.joinable()) reader.join();
    if (stream) {
      dub_stream_close(stream);
      stream = nullptr;
    }
  }

  // JS thread only: close() or the last JS reference going away.
  void Stop() {
    closed.store(true);
    if (stream) dub_stream_cancel(stream);
    // The reader may be parked inside napi_call_threadsafe_function(blocking)
    // on a full queue that only this thread can drain. Abort wakes it; joining
    // without the abort would deadlock the event loop.
    ReleaseTsfn(napi_tsfn_abort);
    Join();
  }

  // JS thread only: Node is about to free the tsfn. Join the reader first so
  // no thread can use the tsfn after this returns.
  void OnTsfnFinalized() {
    tsfn_released.store(true);
    Join();
  }
};

using SharedStream = std::shared_ptr<StreamHandle>;

void CallJsStreamCallback(napi_env env, napi_value js_cb, void*, void* data) {
  std::unique_ptr<StreamEventPayload> payload(static_cast<StreamEventPayload*>(data));
  if (!env || !js_cb) return;
  napi_value undefined, kind, text;
  napi_get_undefined(env, &undefined);
  if (payload->closed) {
    napi_create_string_utf8(env, payload->error.empty() ? "close" : "error", NAPI_AUTO_LENGTH, &kind);
    napi_create_string_utf8(env, payload->error.c_str(), payload->error.size(), &text);
  } else {
    napi_create_string_utf8(env, "message", NAPI_AUTO_LENGTH, &kind);
    napi_create_string_utf8(env, payload->message.c_str(), payload->message.size(), &text);
  }
  napi_value args[2] = {kind, text};
  napi_call_function(env, undefined, js_cb, 2, args, nullptr);
}

void FinalizeTsfn(napi_env, void* data, void*) {
  std::unique_ptr<SharedStream> holder(static_cast<SharedStream*>(data));
  (*holder)->OnTsfnFinalized();
}

void FinalizeJsRef(napi_env, void* data, void*) {
  std::unique_ptr<SharedStream> holder(static_cast<SharedStream*>(data));
  if ((*holder)->js_refs.fetch_sub(1) == 1) (*holder)->Stop();
}

napi_value CloseStream(napi_env env, napi_callback_info info) {
  void* data = nullptr;
  napi_get_cb_info(env, info, nullptr, nullptr, nullptr, &data);
  if (auto* holder = static_cast<SharedStream*>(data)) {
    (*holder)->Stop();
  }
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  return undefined;
}

struct SubscribeWork {
  napi_async_work work{};
  napi_deferred deferred{};
  SharedStream handle = std::make_shared<StreamHandle>();
  std::string path;
  std::string request;
  unsigned timeout = 10000;
  char* ack = nullptr;
  size_t ack_size = 0;
  char* error = nullptr;
  ~SubscribeWork() {
    dub_free(ack);
    dub_free(error);
  }
};

void ExecuteSubscribe(napi_env, void* data) {
  auto& w = *static_cast<SubscribeWork*>(data);
  dub_stream_open(w.path.c_str(), w.request.data(), w.request.size(), w.timeout,
                  &w.handle->stream, &w.ack, &w.ack_size, &w.error);
}

void RejectSubscribe(napi_env env, napi_deferred deferred, const char* message) {
  napi_value text, err;
  napi_create_string_utf8(env, message, NAPI_AUTO_LENGTH, &text);
  napi_create_error(env, nullptr, text, &err);
  napi_reject_deferred(env, deferred, err);
}

// Reader thread body. Uses the tsfn only until a call reports it is closing.
void ReadStream(StreamHandle* raw) {
  for (;;) {
    char* msg = nullptr;
    size_t msg_size = 0;
    char* read_err = nullptr;
    const int rc = dub_stream_read(raw->stream, &msg, &msg_size, &read_err);
    auto* payload = new StreamEventPayload();
    const bool is_message = rc == 0 && msg;
    if (is_message) {
      payload->message.assign(msg, msg_size);
    } else {
      payload->closed = true;
      if (rc < 0 && read_err) payload->error = read_err;
    }
    dub_free(msg);
    dub_free(read_err);
    if (!is_message && raw->closed.load()) {
      // JS already closed the stream; it does not want a close notification.
      delete payload;
      break;
    }
    // Blocking mode gives backpressure and guarantees the close notification
    // is delivered even when the queue is full. Stop() aborts a parked call.
    if (napi_call_threadsafe_function(raw->tsfn, payload, napi_tsfn_blocking) != napi_ok) {
      // The tsfn is closing; this thread's reference is already gone.
      delete payload;
      raw->tsfn_released.store(true);
      break;
    }
    if (!is_message) break;
  }
  raw->ReleaseTsfn(napi_tsfn_release);
}

void CompleteSubscribe(napi_env env, napi_status status, void* data) {
  std::unique_ptr<SubscribeWork> w(static_cast<SubscribeWork*>(data));
  napi_delete_async_work(env, w->work);
  SharedStream handle = w->handle;
  if (status != napi_ok || w->error || !handle->stream) {
    handle->Stop();
    RejectSubscribe(env, w->deferred, w->error ? w->error : "Failed to open Dub stream");
    return;
  }

  napi_value result, ack_val, close_fn;
  auto* object_ref = new SharedStream(handle);
  auto* close_ref = new SharedStream(handle);
  bool object_owned = false, close_owned = false;
  bool ok = napi_create_object(env, &result) == napi_ok &&
            napi_create_string_utf8(env, w->ack ? w->ack : "", w->ack_size, &ack_val) == napi_ok &&
            napi_create_function(env, "close", NAPI_AUTO_LENGTH, CloseStream, close_ref, &close_fn) == napi_ok;
  if (ok) {
    handle->js_refs.store(2);
    close_owned = napi_add_finalizer(env, close_fn, close_ref, FinalizeJsRef, nullptr, nullptr) == napi_ok;
    object_owned = napi_wrap(env, result, object_ref, FinalizeJsRef, nullptr, nullptr) == napi_ok;
    ok = close_owned && object_owned &&
         napi_set_named_property(env, result, "ack", ack_val) == napi_ok &&
         napi_set_named_property(env, result, "close", close_fn) == napi_ok;
  }
  if (!close_owned) delete close_ref;
  if (!object_owned) delete object_ref;
  if (!ok) {
    handle->Stop();
    RejectSubscribe(env, w->deferred, "Failed to create Dub stream handle");
    return;
  }
  StreamHandle* raw = handle.get();
  raw->reader = std::thread(ReadStream, raw);
  napi_resolve_deferred(env, w->deferred, result);
}

napi_value Subscribe(napi_env env, napi_callback_info info) {
  size_t argc = 4; napi_value argv[4];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  auto w = std::make_unique<SubscribeWork>();
  if (argc < 4 || !ReadString(env, argv[0], w->path) || !ReadString(env, argv[1], w->request)) {
    napi_throw_type_error(env, nullptr, "subscribe(socketPath, json, timeoutMs, callback) requires valid arguments");
    return nullptr;
  }
  double timeout_val;
  if (napi_get_value_double(env, argv[2], &timeout_val) != napi_ok || !dub_limits::TimeoutNumberValid(timeout_val)) {
    napi_throw_range_error(env, nullptr, "timeoutMs must be an integer between 1 and 300000");
    return nullptr;
  }
  w->timeout = static_cast<unsigned>(timeout_val);
  napi_valuetype cb_type;
  if (napi_typeof(env, argv[3], &cb_type) != napi_ok || cb_type != napi_function) {
    napi_throw_type_error(env, nullptr, "callback must be a function");
    return nullptr;
  }

  napi_value resource_name, promise;
  napi_create_string_utf8(env, "dub.subscribe", NAPI_AUTO_LENGTH, &resource_name);
  auto* tsfn_ref = new SharedStream(w->handle);
  if (napi_create_threadsafe_function(
          env, argv[3], nullptr, resource_name, dub_limits::kStreamQueueDepth, 1, tsfn_ref, FinalizeTsfn, nullptr,
          CallJsStreamCallback, &w->handle->tsfn) != napi_ok) {
    delete tsfn_ref;
    w->handle->tsfn = nullptr;
    napi_throw_error(env, nullptr, "Cannot create threadsafe function for Dub stream");
    return nullptr;
  }
  napi_unref_threadsafe_function(env, w->handle->tsfn);

  if (napi_create_promise(env, &w->deferred, &promise) != napi_ok ||
      napi_create_async_work(env, nullptr, resource_name, ExecuteSubscribe, CompleteSubscribe, w.get(), &w->work) != napi_ok) {
    w->handle->Stop();
    napi_throw_error(env, nullptr, "Cannot create Dub subscribe work");
    return nullptr;
  }
  if (napi_queue_async_work(env, w->work) != napi_ok) {
    napi_delete_async_work(env, w->work);
    w->handle->Stop();
    napi_throw_error(env, nullptr, "Cannot queue Dub subscribe work");
    return nullptr;
  }
  w.release();
  return promise;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_value request, subscribe;
  napi_create_function(env, "request", NAPI_AUTO_LENGTH, Request, nullptr, &request);
  napi_create_function(env, "subscribe", NAPI_AUTO_LENGTH, Subscribe, nullptr, &subscribe);
  napi_set_named_property(env, exports, "request", request);
  napi_set_named_property(env, exports, "subscribe", subscribe);
  return exports;
}
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
