/*
 * TensorFlow.js bundles regenerator-runtime, which sets a global with
 * `regeneratorRuntime = ...` and, if that fails in strict mode, falls back to
 * `Function(...)` (a form of eval). The security policy blocks eval, which
 * would break TensorFlow.js. Declaring the global first lets the normal
 * assignment succeed, so no eval is needed and the policy can stay strict.
 */
window.regeneratorRuntime = undefined;
