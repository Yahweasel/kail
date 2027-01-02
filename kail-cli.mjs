#!/usr/bin/env node

import * as fs from 'fs/promises';
import * as path from 'path';

/******************************************************************************
Copyright (c) Microsoft Corporation.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
***************************************************************************** */
/* global Reflect, Promise, SuppressedError, Symbol, Iterator */


function __values(o) {
    var s = typeof Symbol === "function" && Symbol.iterator, m = s && o[s], i = 0;
    if (m) return m.call(o);
    if (o && typeof o.length === "number") return {
        next: function () {
            if (o && i >= o.length) o = void 0;
            return { value: o && o[i++], done: !o };
        }
    };
    throw new TypeError(s ? "Object is not iterable." : "Symbol.iterator is not defined.");
}

function __asyncValues(o) {
    if (!Symbol.asyncIterator) throw new TypeError("Symbol.asyncIterator is not defined.");
    var m = o[Symbol.asyncIterator], i;
    return m ? m.call(o) : (o = typeof __values === "function" ? __values(o) : o[Symbol.iterator](), i = {}, verb("next"), verb("throw"), verb("return"), i[Symbol.asyncIterator] = function () { return this; }, i);
    function verb(n) { i[n] = o[n] && function (v) { return new Promise(function (resolve, reject) { v = o[n](v), settle(resolve, reject, v.done, v.value); }); }; }
    function settle(resolve, reject, d, v) { Promise.resolve(v).then(function(v) { resolve({ value: v, done: d }); }, reject); }
}

typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
};

/*
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
// Cache of images converted to lossy formats
const lossyImageCache = new WeakMap();
/**
 * Convert an image to a lossy format (JPEG/WebP) for compatibility with
 * models that have data size limits.
 * @param image  Image to convert
 * @returns The image, possibly in a lossy format
 */
async function lossyImage(image) {
    if (lossyImageCache.has(image))
        return lossyImageCache.get(image);
    // 1. Convert it to an Image
    const img = new Image();
    if (image.type === "image_url")
        img.src = image.image_url.url;
    else
        img.src = image.source.url;
    {
        const ok = await new Promise(res => {
            img.onload = () => res(true);
            img.onerror = () => res(false);
        });
        if (!ok) {
            lossyImageCache.set(image, image);
            return image;
        }
    }
    // 2. Draw it on a canvas
    const canvas = new OffscreenCanvas(img.width, img.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    // 3. Try formats
    let ret = null;
    async function tryFormat(mime, quality) {
        const blob = await canvas.convertToBlob({
            type: mime,
            quality
        });
        if (!blob.type.startsWith(mime))
            return false;
        const rdr = new FileReader();
        const rdrP = new Promise(res => {
            rdr.onload = () => {
                ret = rdr.result;
                res(true);
            };
            rdr.onerror = () => res(false);
        });
        rdr.readAsDataURL(blob);
        return await rdrP;
    }
    //(await tryFormat("image/webp", 0.8)) ||
    (await tryFormat("image/jpeg", 0.9));
    if (ret) {
        let lossy;
        if (image.type === "image_url") {
            lossy = {
                type: "image_url",
                image_url: { url: ret }
            };
        }
        else {
            lossy = {
                type: "image",
                source: {
                    type: "url",
                    url: ret
                }
            };
        }
        lossyImageCache.set(image, lossy);
        return lossy;
    }
    else {
        lossyImageCache.set(image, image);
        return image;
    }
}
/**
 * Convert all images in a conversation to lossy formats for compatibility.
 * @param conv  Conversation to convert
 * @returns Copy of conversation with lossy images
 */
async function lossyConversation(conv) {
    const ret = [];
    for (const c of conv) {
        if (typeof c.content === "string" ||
            c.content.findIndex(x => x.type === "image_url") < 0) {
            ret.push(c);
            continue;
        }
        const cc = {};
        Object.assign(cc, c);
        cc.content = [];
        for (const part of c.content) {
            if (part.type !== "image_url") {
                cc.content.push(part);
                continue;
            }
            cc.content.push(await lossyImage(part));
        }
        ret.push(cc);
    }
    return ret;
}
/**
 * Fix up data in messages for compatibility. Removes hidden messages and
 * metadata, and removes data: URI headers from audio and video data for
 * llama.cpp compatibility.
 * @param conv  Conversation to fix up
 * @param api  API to use (OpenAI or Anthropic)
 * @returns Copy of conversation with fixed up data URLs
 */
function dataFixup(conv, api) {
    const ret = [];
    for (const c of conv) {
        if (c.kail_hidden)
            continue;
        if (typeof c.content === "string") {
            let cc = c;
            // Perhaps lift reasoning content
            if (api === "anthropic" && (c.reasoning_content || c.tool_calls)) {
                cc = {
                    role: c.role,
                    content: [{
                            type: "text",
                            text: c.content
                        }]
                };
                // Lift reasoning
                if (c.reasoning_content) {
                    cc.content.unshift({
                        type: "thinking",
                        thinking: c.reasoning_content
                    });
                }
                // Lift tool calls
                if (api === "anthropic" && c.tool_calls) {
                    for (const tc of c.tool_calls) {
                        cc.content.push({
                            type: "tool_use",
                            id: tc.id,
                            name: tc.function.name,
                            input: tc.function.arguments
                        });
                    }
                }
            }
            ret.push(cc);
            continue;
        }
        // Modify the content to fit the API
        const cc = {};
        Object.assign(cc, c);
        cc.content = [];
        if (cc.tool_calls)
            cc.tool_calls = cc.tool_calls.slice(0);
        if (api === "anthropic" && c.reasoning_content) {
            cc.content.push({
                type: "thinking",
                thinking: c.reasoning_content
            });
            delete cc.reasoning_content;
        }
        for (const part of c.content) {
            let pp = {};
            Object.assign(pp, part);
            delete pp._meta;
            // Audio and video is really just meant to be Base64
            if (part.type === "input_audio" ||
                part.type === "input_video") {
                let url;
                if (part.type === "input_audio")
                    url = part.input_audio.url;
                else
                    url = part.input_video.url;
                const data = {
                    data: url.slice(url.indexOf(",") + 1)
                };
                if (part.type === "input_audio")
                    pp.input_audio = data;
                else
                    pp.input_video = data;
            }
            // Convert between APIs
            if (api === "openai") {
                if (part.type === "thinking") {
                    if (typeof cc.reasoning_content !== "string")
                        cc.reasoning_content = "";
                    cc.reasoning_content += part.thinking;
                    continue;
                }
                else if (part.type === "tool_use") {
                    cc.tool_calls = cc.tool_calls || [];
                    cc.tool_calls.push({
                        type: "function",
                        id: part.id,
                        function: {
                            name: part.name,
                            arguments: part.input
                        }
                    });
                    continue;
                }
                else if (part.type === "image") {
                    pp = {
                        type: "image_url",
                        image_url: {
                            url: part.source.url
                        }
                    };
                }
            }
            else { // anthropic
                if (part.type === "tool_use") {
                    pp = {
                        type: "tool_use",
                        id: part.id,
                        name: part.name,
                        input: JSON.parse(part.input)
                    };
                }
                else if (part.type === "image_url") {
                    pp = {
                        type: "image",
                        source: {
                            type: "url",
                            url: part.image_url.url
                        }
                    };
                }
            }
            cc.content.push(pp);
        }
        // Modify tool calls to fit the API
        if (api === "anthropic" && c.tool_calls) {
            for (const tc of c.tool_calls) {
                cc.content.push({
                    type: "tool_use",
                    id: tc.id,
                    name: tc.function.name,
                    input: tc.function.arguments
                });
            }
            delete cc.tool_calls;
        }
        // If we just flattened the content down to a single text, replace it
        if (cc.content.length === 1 &&
            cc.content[0].type === "text") {
            cc.content = cc.content[0].text;
        }
        ret.push(cc);
    }
    return ret;
}
/**
 * Regularize delta messages from whichever API (OpenAI or Anthropic).
 * @param delta  The delta message to regularize
 * @returns The delta to apply, or null if none
 */
function deltaRegularize(delta) {
    // Metadata
    if (!delta || delta.type === "message_start")
        return null;
    const ret = {
        index: -1,
        content: null
    };
    if (delta.choices) {
        // OpenAI API
        if (!delta.choices[0] || !delta.choices[0].delta) {
            // More metadata
            return null;
        }
        delta = delta.choices[0].delta;
        if (delta.reasoning_content) {
            ret.content = {
                type: "thinking",
                thinking: delta.reasoning_content
            };
        }
        else if (delta.tool_calls) {
            if (delta.tool_calls.length !== 1) {
                throw new Error(`Cannot accept multiple tool calls in one delta: ${JSON.stringify(delta)}`);
            }
            const tool_call = delta.tool_calls[0];
            const tc = {
                type: "tool_use",
                id: "",
                name: "",
                input: ""
            };
            if (tool_call.index)
                ret.index = tool_call.index;
            if (tool_call.id)
                tc.id = tool_call.id;
            if (tool_call.function) {
                if (tool_call.function.name)
                    tc.name = tool_call.function.name;
                if (tool_call.function.arguments)
                    tc.input = tool_call.function.arguments;
            }
            ret.content = tc;
        }
        else if (typeof delta.content === "string") {
            ret.content = {
                type: "text",
                text: delta.content
            };
        }
        else {
            if (delta.content === null || Object.keys(delta).length === 0) {
                // Just a keepalive
                return null;
            }
            throw new Error(`Unrecognized OpenAI delta: ${JSON.stringify(delta)}`);
        }
        return ret;
    }
    else if (delta.type) {
        // Anthropic API
        if (delta.type === "content_block_start") {
            ret.index = delta.index;
            delta = delta.content_block;
        }
        else if (delta.type === "content_block_delta") {
            ret.index = delta.index;
            delta = delta.delta;
        }
        switch (delta.type) {
            case "thinking":
            case "thinking_delta":
                ret.content = {
                    type: "thinking",
                    thinking: delta.thinking
                };
                break;
            case "tool_use":
            case "input_json":
            case "input_json_delta":
                {
                    let recognized = false;
                    const tc = {
                        type: "tool_use"
                    };
                    if (delta.id)
                        tc.id = delta.id;
                    if (delta.name) {
                        recognized = true;
                        tc.name = delta.name;
                    }
                    if (delta.partial_json) {
                        recognized = true;
                        tc.input = delta.partial_json;
                    }
                    if (!recognized) {
                        throw new Error(`Unrecognized Anthropic tool call: ${JSON.stringify(delta)}`);
                    }
                    ret.content = tc;
                    break;
                }
            case "text":
            case "text_delta":
                ret.content = {
                    type: "text",
                    text: delta.text
                };
                break;
            case "signature":
            case "signature_delta":
            case "content_block_stop":
            case "message_delta":
            case "message_stop":
                return null;
            default:
                throw new Error(`Unrecognized Anthropic delta: ${JSON.stringify(delta)}`);
        }
        return ret;
    }
    throw new Error(`Unrecognized delta: ${JSON.stringify(delta)}`);
}

/**
 * Global event target for application-wide events.
 */
const events = new EventTarget();
const KAILEvent = typeof CustomEvent !== "undefined"
    ? CustomEvent
    : class KAILEvent extends Event {
        constructor(type, opts = {}) {
            super(type);
            this.detail = opts.detail || null;
        }
    };
/**
 * Dispatch a custom event on the global event target.
 * @param type  Type of event to dispatch
 * @param detail  Detail object to include with the event
 */
function dispatch(type, detail) {
    events.dispatchEvent(new KAILEvent(type, { detail }));
}

/*
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
/**
 * Tool groups, to be filled in by other sources.
 */
const toolGroups = Object.create(null);
/**
 * Tools, to be filled in by other sources.
 */
const tools = Object.create(null);
/**
 * Function to register a tool group.
 * @param id  Internal ID for the group
 * @param name  Public name for the group
 */
function registerToolGroup(id, name) {
    if (toolGroups[id])
        return;
    toolGroups[id] = { name, tools: Object.create(null) };
}
/**
 * Function to register a tool (add it to the tools list).
 * @param group  The group to register the tool in
 * @param tool  Tool to register
 */
function registerTool(group, tool) {
    registerToolGroup(group, group);
    toolGroups[group].tools[tool.name] = tool;
    // Try variations of the name for the registered tool
    let tryName = tool.name;
    if (tools[tryName])
        tryName = `${group}_${tool.name}`;
    let idx = 2;
    while (tools[tryName])
        tryName = `${group}_${tool.name}_${idx++}`;
    // And register it with the chosen name
    tools[tryName] = tool;
    tool.name = tryName;
    try {
        tool.schema.function.name = tryName;
    }
    catch (_) { }
    dispatch("register-tool", {
        groupId: group, group: toolGroups[group], tool
    });
}
/**
 * Create a simple tool function for a tool handled by the server.
 * @param name  Tool name
 */
function simpleRemoteTool(name) {
    return async (conv, arg) => {
        try {
            const f = await fetch(`/tools/${name}`, {
                method: "POST",
                headers: {
                    "content-type": "application/json"
                },
                body: JSON.stringify({ conv, arg })
            });
            return await f.json();
        }
        catch (ex) {
            return `ERROR: ${ex}`;
        }
    };
}
globalThis.KAIL = globalThis.KAIL || {};
KAIL.toolGroups = toolGroups;
KAIL.tools = tools;
KAIL.registerToolGroup = registerToolGroup;
KAIL.registerTool = registerTool;
KAIL.simpleRemoteTool = simpleRemoteTool;

/*!
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
// Handle arguments
function usage() {
    console.log(`Use: kail-cli [conversation file] [options]
Options:
    -c|--config <config file>
    -m|--model <model name>
    -p|--prompt-file <prompt file>
    -P|--prompt <prompt>
    -t|--list-tools
`);
}
let mode = "ai";
let configFile = null;
let cmdLineModel = null;
let convFile = null;
let promptFile = null;
let prompt = null;
for (let ai = 2; ai < process.argv.length; ai++) {
    const arg = process.argv[ai];
    if (arg[0] === "-") {
        switch (arg) {
            case "-c":
            case "--config":
                configFile = process.argv[++ai];
                break;
            case "-m":
            case "--model":
                cmdLineModel = process.argv[++ai];
                break;
            case "-p":
            case "--prompt-file":
                promptFile = process.argv[++ai];
                break;
            case "-P":
            case "--prompt":
                prompt = process.argv[++ai];
                break;
            case "-t":
            case "--list-tools":
                mode = "tools-list";
                break;
            case "-h":
            case "--help":
                usage();
                process.exit(0);
            default:
                usage();
                process.exit(1);
        }
    }
    else if (!convFile) {
        convFile = arg;
    }
    else {
        usage();
        process.exit(1);
    }
}
// Try to get our configuration
let config = {};
if (configFile) {
    config = JSON.parse(await fs.readFile(configFile, "utf8"));
}
else {
    try {
        config = JSON.parse(await fs.readFile("kail-cli-config.json", "utf8"));
    }
    catch (ex) {
        try {
            config = JSON.parse(await fs.readFile(`${path.dirname(process.argv[1])}/kail-cli-config.json`, "utf8"));
        }
        catch (ex) { }
    }
}
if (cmdLineModel)
    config.model = cmdLineModel;
if (!config.model) {
    console.error(`You must provide a model, either through config.model or the -m command line
argument.
`);
    process.exit(1);
}
const api = config.api || "anthropic";
const apiTarget = (api === "openai") ? "chat/completions" : "messages";
const bili = !!config.bili ? "/bili" : "";
KAIL.cliConfig = config;
KAIL.host = config.host || "http://localhost:8189";
KAIL.model = config.model;
// Load tools
{
    const toolDir = `${path.dirname(process.argv[1])}/plugins/client`;
    for (const file of await fs.readdir(toolDir)) {
        if (!/\.mjs$/.test(file))
            continue;
        try {
            await import(`${toolDir}/${file}`);
        }
        catch (ex) {
            console.error(ex);
        }
    }
    if (config.whitelist) {
        for (const tool in KAIL.tools)
            KAIL.tools[tool].enabled = false;
        for (const tool of config.whitelist) {
            if (tool in KAIL.tools)
                KAIL.tools[tool].enabled = true;
        }
    }
    if (config.blacklist) {
        for (const tool of config.blacklist) {
            if (tool in KAIL.tools)
                KAIL.tools[tool].enabled = false;
        }
    }
}
if (mode === "tools-list") {
    // We were only asked to list the tools
    console.log(JSON.stringify(Object.keys(KAIL.tools)));
    process.exit(0);
}
/**
 * Perform completion steps on this conversation. What exactly constitutes
 * completion steps depends on the conversation, but generally, a user message
 * expects a response, and an assistant message may want to use a tool.
 * @param conv  Conversation to complete
 */
async function complete(conv) {
    const turns = [];
    for (const nm in KAIL.tools) {
        const tool = KAIL.tools[nm];
        if (tool.turn && tool.enabled)
            turns.push(tool.turn);
    }
    while (true) {
        const lastMessage = conv.messages[conv.messages.length - 1];
        // Check any turn tools
        {
            let redo = false;
            for (const turn of turns) {
                const res = await turn(conv);
                if (res) {
                    if (res.redoTurn) {
                        redo = true;
                        break;
                    }
                }
            }
            if (redo)
                continue;
        }
        // Collect tool calls
        let toolCalls = null;
        if (lastMessage.role === "assistant") {
            toolCalls = [];
            if (typeof lastMessage.content !== "string") {
                toolCalls.push.apply(toolCalls, lastMessage.content.filter(x => x.type === "tool_use"));
            }
            if (lastMessage.tool_calls) {
                toolCalls.push.apply(toolCalls, lastMessage.tool_calls);
            }
        }
        if (!lastMessage ||
            lastMessage.role === "user" ||
            lastMessage.role === "tool") {
            // Need assistant completion
            if (!await completeAssistant(conv))
                break;
        }
        else if (toolCalls && toolCalls.length) {
            // Assistant message, but with function calls
            for (const tca of toolCalls) {
                // Regularize
                let id;
                let name;
                let args;
                if (tca.function) {
                    const tc = tca;
                    id = tc.id;
                    name = tc.function.name;
                    args = tc.function.arguments;
                }
                else {
                    const tc = tca;
                    id = tc.id;
                    name = tc.name;
                    args = tc.input;
                }
                const tool = KAIL.tools[name];
                const msg = {
                    role: "tool",
                    tool_call_id: id,
                    content: ""
                };
                if (lastMessage.kail_hidden)
                    msg.kail_hidden = true;
                const toolRes = await (async () => {
                    if (tool) {
                        try {
                            return await tool.function(conv, args);
                        }
                        catch (ex) {
                            return `ERROR: ${ex}`;
                        }
                    }
                    else {
                        return "";
                    }
                })();
                if (toolRes.response) {
                    const act = toolRes;
                    msg.content = act.response;
                    if (act.meta)
                        msg._meta = act.meta;
                }
                else {
                    msg.content = toolRes;
                }
                /* MCP is allowed to send some alt formats that we don't/can't
                 * support. */
                if (msg.content instanceof Array) {
                    for (let pi = 0; pi < msg.content.length; pi++) {
                        const part = msg.content[pi];
                        if (part.type === "image") {
                            part.type = "image_url";
                            part.image_url = {
                                url: `data:${part.mimeType};base64,${part.data}`
                            };
                            delete part.mimeType;
                            delete part.data;
                        }
                        else if (part.type === "audio") {
                            part.type = "input_audio";
                            part.input_audio = {
                                url: `data:${part.mimeType};base64,${part.data}`
                            };
                            delete part.mimeType;
                            delete part.data;
                        }
                        else if (part.type === "resource_link") {
                            msg.content.splice(pi, 1);
                            pi--;
                        }
                    }
                }
                conv.messages.push(msg);
            }
        }
        else {
            // Complete
            break;
        }
        // Save the conversation as it is now
        if (convFile) {
            await fs.writeFile(`${convFile}.tmp`, JSON.stringify(conv, null, 2));
            await fs.rename(`${convFile}.tmp`, convFile);
        }
    }
}
/**
 * Complete an assistant message (call the AI) and handle streaming response.
 * @param conv  Conversation to complete
 * @returns True if completion succeeded, false if cancelled or failed
 */
async function completeAssistant(conv) {
    var _a, e_1, _b, _c;
    const msg = conv.inProgress = {
        role: "assistant",
        content: []
    };
    const toolCalls = [];
    try {
        const inputMessages = dataFixup(conv.messages, api);
        // Set up our query with the settings
        const req = {
            model: config.model,
            stream: true,
            messages: inputMessages
        };
        if (api === "anthropic") {
            req.tools = Object.values(KAIL.tools)
                .filter(x => x.function && x.enabled)
                .map(x => ({
                name: x.name,
                description: x.schema.function.description,
                input_schema: x.schema.function.parameters
            }));
            req.max_tokens = 1024 * 1024 * 1024;
        }
        else if (api === "openai") {
            req.tools = Object.values(KAIL.tools)
                .filter(x => x.function && x.enabled)
                .map(x => x.schema);
        }
        else
            throw Error("unreachable");
        // Other request parameters
        if (config.reqParams)
            Object.assign(req, config.reqParams);
        // Query the AI
        const reqInit = {
            method: "POST",
            headers: {
                "content-type": "application/json"
            },
            body: JSON.stringify(req)
        };
        let f = await fetch(`${KAIL.host}${bili}/v1/${apiTarget}`, reqInit);
        if (f.status === 413 /* content too large */) {
            // Try lossy
            req.messages = await lossyConversation(inputMessages);
            reqInit.body = JSON.stringify(req);
            f = await fetch(`${KAIL.host}${bili}/v1/${apiTarget}`, reqInit);
        }
        if (f.status < 200 || f.status >= 300) {
            let detail = null;
            try {
                detail = await f.json();
            }
            catch (ex) { }
            throw Error(`${f.status} ${f.statusText}: ${JSON.stringify(detail)}`);
        }
        // Get and stream the content
        let input = "";
        const tdr = new TextDecoderStream();
        f.body.pipeTo(tdr.writable);
        try {
            for (var _d = true, _e = __asyncValues(tdr.readable), _f; _f = await _e.next(), _a = _f.done, !_a; _d = true) {
                _c = _f.value;
                _d = false;
                const chunk = _c;
                input += chunk;
                const lines = input.split("\n");
                input = lines.pop();
                for (const line of lines) {
                    if (!line || line === ":")
                        continue;
                    const parts = /^([^:]*): *(.*)/.exec(line);
                    if (!parts) {
                        throw Error(`Invalid data from completion server: ${JSON.stringify(line)}`);
                    }
                    if (parts[1] !== "data")
                        continue;
                    if (parts[2][0] === "[")
                        continue;
                    const delta = deltaRegularize(JSON.parse(parts[2]));
                    if (!delta)
                        continue;
                    // Get out the current content part
                    let contentPartIdx = -1;
                    let contentPart = null;
                    let contentPartNew = false;
                    if (delta.content.type !== "none" &&
                        (api !== "openai" || delta.content.type !== "tool_use")) {
                        const content = msg.content;
                        let idx = delta.index;
                        if (idx < 0) {
                            /* Check if we should be using the last one or making a
                             * new one. */
                            if (msg.content.length > 0 &&
                                (delta.content.type === "thinking" ||
                                    delta.content.type === "text" ||
                                    delta.content.type === "tool_use")) {
                                idx = msg.content.length - 1;
                                contentPart = content[idx];
                                if (contentPart.type !== delta.content.type)
                                    idx++;
                            }
                            else {
                                idx = msg.content.length;
                            }
                        }
                        // Get up to this part
                        while (idx > msg.content.length) {
                            msg.content.push({
                                type: "thinking",
                                thinking: ""
                            });
                        }
                        // And possibly append it
                        if (idx >= msg.content.length) {
                            if (delta.content.type === "thinking") {
                                content.push({
                                    type: "thinking",
                                    thinking: ""
                                });
                            }
                            else if (delta.content.type === "text") {
                                content.push({
                                    type: "text",
                                    text: ""
                                });
                            }
                            else if (delta.content.type === "tool_use") {
                                content.push({
                                    type: "tool_use",
                                    id: "",
                                    name: "",
                                    input: ""
                                });
                            }
                            else {
                                content.push(delta.content);
                                /* We've already consumed this content, so don't try to
                                 * re-append it. */
                                delta.content = {
                                    type: "none"
                                };
                            }
                            contentPartNew = true;
                        }
                        contentPartIdx = idx;
                        contentPart = content[idx];
                    }
                    // Print metadata
                    if (contentPartNew && contentPartIdx > 0) {
                        const lastPart = msg.content[contentPartIdx - 1];
                        if (lastPart.type === "thinking")
                            process.stdout.write("\n</think>\n");
                        else if (lastPart.type === "text")
                            process.stdout.write("\n");
                        else if (lastPart.type === "tool_use")
                            process.stdout.write("\n</tool>\n");
                    }
                    if (contentPartNew && contentPart && contentPart.type === "thinking")
                        process.stdout.write("<think>\n");
                    // Append this delta, whatever it may be
                    switch (delta.content.type) {
                        case "thinking":
                            process.stdout.write(delta.content.thinking);
                            contentPart.thinking +=
                                delta.content.thinking;
                            break;
                        case "tool_use":
                            {
                                // For tool use we need to do our own selection
                                let tc = contentPart;
                                if (api === "openai") {
                                    if (delta.index < 0 && delta.content.id) {
                                        // Try to find it by ID
                                        for (let tcidx = 0; tcidx < toolCalls.length; tcidx++) {
                                            if (toolCalls[tcidx].id === delta.content.id) {
                                                delta.index = tcidx;
                                                break;
                                            }
                                        }
                                        if (delta.index < 0) {
                                            // Didn't find it, make a new one
                                            delta.index = toolCalls.length;
                                        }
                                    }
                                    if (delta.index < 0) {
                                        // Use the most recent one or start fresh
                                        if (toolCalls.length)
                                            delta.index = toolCalls.length - 1;
                                        else
                                            delta.index = 0;
                                    }
                                    while (delta.index >= toolCalls.length) {
                                        tc = {
                                            type: "tool_use",
                                            id: "",
                                            name: "",
                                            input: ""
                                        };
                                        toolCalls.push(tc);
                                        msg.content.push(tc);
                                    }
                                    tc = toolCalls[delta.index];
                                }
                                // We need to detect when we've changed tools by ID
                                if (delta.content.id && tc.id &&
                                    delta.content.id !== tc.id) {
                                    tc = {
                                        type: "tool_use",
                                        id: "",
                                        name: "",
                                        input: ""
                                    };
                                    msg.content.push(tc);
                                }
                                if (!tc.id)
                                    process.stdout.write("<tool>\n");
                                if (delta.content.id)
                                    tc.id += delta.content.id;
                                if (delta.content.call_id) {
                                    tc.call_id = tc.call_id || "";
                                    tc.call_id += delta.content.call_id;
                                }
                                if (delta.content.name) {
                                    process.stdout.write(delta.content.name);
                                    tc.name += delta.content.name;
                                }
                                if (delta.content.input) {
                                    if (!tc.input)
                                        process.stdout.write(" ");
                                    process.stdout.write(delta.content.input);
                                    tc.input += delta.content.input;
                                }
                                break;
                            }
                        case "text":
                            process.stdout.write(delta.content.text);
                            contentPart.text +=
                                delta.content.text;
                            break;
                        case "none":
                            // Introduced by our own system
                            break;
                        default:
                            throw new Error(`Unexpected delta type ${delta.content.type}`);
                    }
                }
            }
        }
        catch (e_1_1) { e_1 = { error: e_1_1 }; }
        finally {
            try {
                if (!_d && !_a && (_b = _e.return)) await _b.call(_e);
            }
            finally { if (e_1) throw e_1.error; }
        }
    }
    catch (ex) {
        msg.role = "system";
        process.stdout.write(`\n\nERROR: ${ex}`);
        msg.content.push({
            type: "text",
            text: `\n\nERROR: ${ex}`
        });
    }
    // End whatever we were in
    {
        const content = msg.content;
        if (content.length) {
            const lastPart = content[content.length - 1];
            if (lastPart.type === "thinking")
                process.stdout.write("\n</think>\n");
            else if (lastPart.type === "tool_use")
                process.stdout.write("\n</tool>\n");
        }
    }
    process.stdout.write("\n\n");
    if (conv.inProgress) {
        let msg = conv.inProgress;
        delete conv.inProgress;
        if (api === "openai")
            msg = dataFixup([msg], "openai")[0];
        conv.messages.push(msg);
        return true;
    }
    return false;
}
// Load in the conversation so far
let conv = {
    id: 0,
    messages: []
};
if (convFile) {
    let exists = false;
    try {
        await fs.access(convFile);
        exists = true;
    }
    catch (ex) { }
    if (exists)
        conv = JSON.parse(await fs.readFile(convFile, "utf8"));
}
// Add the prompt
if (typeof prompt === "string") {
    if (promptFile) {
        console.error("Specify only one of a prompt file or a prompt.");
        process.exit(1);
    }
    conv.messages.push({
        role: "user",
        content: prompt
    });
}
else if (promptFile) {
    conv.messages.push({
        role: "user",
        content: await fs.readFile(promptFile, "utf8")
    });
}
// And do the actual AI
await complete(conv);

export { complete };
