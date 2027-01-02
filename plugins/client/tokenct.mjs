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
            if ((c.reasoning_content || c.tool_calls)) {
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
                if (c.tool_calls) {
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
        if (c.reasoning_content) {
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
            { // anthropic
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
        if (c.tool_calls) {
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
 * Helper function to make the request for the context size of a message.
 */
async function contextSize(msg) {
    const messages = [msg];
    let hasTools = [];
    if (typeof msg.content !== "string") {
        for (const part of msg.content) {
            if (part.type === "tool_use") {
                hasTools.push(part.id);
                break;
            }
        }
    }
    for (const tool of hasTools) {
        messages.push({
            role: "tool",
            tool_call_id: tool,
            content: ""
        });
    }
    const f = await fetch(`${KAIL.host}/v1/messages/count_tokens`, {
        method: "POST",
        headers: {
            "content-type": "application/json"
        },
        body: JSON.stringify({
            model: KAIL.model,
            messages
        })
    });
    const ret = await f.json();
    return ret.input_tokens || 0;
}
/**
 * Our turn function tags and annotates every message with its context size,
 * while also adding our total size pseudo messages.
 */
async function turn(conv) {
    let total = 0;
    let turnTotal = 0;
    let turnTools = 0;
    let changed = false;
    for (let idx = 0; idx < conv.messages.length; idx++) {
        const msg = conv.messages[idx];
        if (msg.kail_hidden) {
            if (msg._meta && msg._meta.tokens) {
                /*
                conv.messages.splice(idx, 1);
                idx--;
                changed = true;
                */
                turnTools = 0;
            }
            continue;
        }
        /*
        if (msg._meta) {
            delete msg._meta;
            changed = true;
        }
        continue;
        */
        const amsg = dataFixup([msg])[0];
        let report = false;
        if (!msg._meta || !msg._meta.tokens ||
            typeof msg._meta.tokens.tokens !== "number") {
            msg._meta = msg._meta || {};
            msg._meta.tokens = msg._meta.tokens || {};
            msg._meta.tokens.tokens = await contextSize(amsg);
            report = true;
        }
        const tokens = msg._meta.tokens.tokens;
        total += tokens;
        turnTotal += tokens;
        // Don't interrupt turns
        if (msg.role === "tool") {
            turnTools--;
        }
        else {
            turnTools = 0;
            if (typeof amsg.content !== "string") {
                for (const part of amsg.content) {
                    if (part.type === "tool_use")
                        turnTools++;
                }
            }
        }
        if (turnTools <= 0) {
            if (report) {
                // Add our meta message
                const meta = {
                    role: (msg.role === "tool") ? "user" : msg.role,
                    kail_hidden: true,
                    _meta: { tokens: { report: true } },
                    content: `### TOKENS\n${turnTotal} this turn.\n${total} total.`
                };
                conv.messages.splice(idx + 1, 0, meta);
                if (KAIL.cliConfig)
                    console.log(meta.content);
                changed = true;
            }
            turnTotal = 0;
        }
    }
    return {
        changedHistory: changed,
        redoTurn: changed
    };
}
const tokenct_turn_tool = {
    name: "tokenct_turn",
    enabled: true,
    turn,
    schema: null
};
KAIL.registerToolGroup("tokenct", "Token counting");
KAIL.registerTool("tokenct", tokenct_turn_tool);
