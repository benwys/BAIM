import { needsAsyncTransform, transformToAsync } from "./async_transform.js";

export async function loadTransform() {
    const response = await fetch(browser.runtime.getURL("content/async_request.js"));
    if (!response.ok) throw new Error("Could not load async request helper");
    const prelude = await response.text();
    return code => ({ code: needsAsyncTransform(code) ? prelude + "\n" + transformToAsync(code) : code });
}
