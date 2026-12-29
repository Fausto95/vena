#include <node_api.h>
#include "vena.h"

// Buffer allocation and retries stay in JS. No native state survives a call.
static napi_value run(napi_env env, napi_callback_info info) {
    napi_value args[3], result;
    size_t argc = 3, n, cap;
    void *in, *out;
    uint32_t op;
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||
        argc != 3 || napi_get_value_uint32(env, args[0], &op) != napi_ok ||
        napi_get_buffer_info(env, args[1], &in, &n) != napi_ok ||
        napi_get_buffer_info(env, args[2], &out, &cap) != napi_ok ||
        ((uintptr_t)in < (uintptr_t)out + cap && (uintptr_t)out < (uintptr_t)in + n)) {
        napi_throw_type_error(env, NULL, "Expected opcode and two disjoint buffers");
        return NULL;
    }
    uint64_t len = vena_run(op, in, n, out, cap);
    if (blood_last_trap_code()) {
        napi_throw_error(env, NULL, blood_last_trap_msg());
        return NULL;
    }
    napi_create_double(env, (double)len, &result);
    return result;
}
static napi_value init(napi_env env, napi_value exports) {
    napi_value fn;
    napi_create_function(env, "run", NAPI_AUTO_LENGTH, run, NULL, &fn);
    return fn;
}
NAPI_MODULE(vena, init)
