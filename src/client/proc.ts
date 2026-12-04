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

import * as iface from "./iface";

type MessageContentImage =
    iface.MessageContentImageOpenAI | iface.MessageContentImageAnthropic;

// Cache of images converted to lossy formats
const lossyImageCache: WeakMap<
    MessageContentImage, MessageContentImage
> = new WeakMap();

/**
 * Convert an image to a lossy format (JPEG/WebP) for compatibility with
 * models that have data size limits.
 * @param image  Image to convert
 * @returns The image, possibly in a lossy format
 */
async function lossyImage(
    image: MessageContentImage
): Promise<MessageContentImage> {
    if (lossyImageCache.has(image))
        return lossyImageCache.get(image)!;

    // 1. Convert it to an Image
    const img = new Image();
    if (image.type === "image_url")
        img.src = image.image_url.url;
    else
        img.src = image.source.url;
    {
        const ok = await new Promise<boolean>(res => {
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
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);

    // 3. Try formats
    let ret: string | null = null;
    async function tryFormat(mime: string, quality: number) {
        const blob = await canvas.convertToBlob({
            type: mime,
            quality
        });
        if (!blob.type.startsWith(mime))
            return false;

        const rdr = new FileReader();
        const rdrP = new Promise<boolean>(res => {
            rdr.onload = () => {
                ret = <string> rdr.result;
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
        let lossy: MessageContentImage;
        if (image.type === "image_url") {
            lossy = <iface.MessageContentImageOpenAI> {
                type: "image_url",
                image_url: {url: ret}
            };
        } else {
            lossy = <iface.MessageContentImageAnthropic> {
                type: "image",
                source: {
                    type: "url",
                    url: ret
                }
            };
        }
        lossyImageCache.set(image, lossy);
        return lossy;

    } else {
        lossyImageCache.set(image, image);
        return image;

    }
}

/**
 * Convert all images in a conversation to lossy formats for compatibility.
 * @param conv  Conversation to convert
 * @returns Copy of conversation with lossy images
 */
export async function lossyConversation(conv: iface.Message[]): Promise<iface.Message[]> {
    const ret: iface.Message[] = [];

    for (const c of conv) {
        if (
            typeof c.content === "string" ||
            c.content.findIndex(x => x.type === "image_url") < 0
        ) {
            ret.push(c);
            continue;
        }

        const cc: iface.Message = <any> {};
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
export function dataFixup(
    conv: iface.Message[], api: iface.AIAPI
): iface.Message[] {
    const ret: iface.Message[] = [];

    for (const c of conv) {
        if (c.kail_hidden)
            continue;

        if (typeof c.content === "string") {
            let cc = c;

            // Perhaps lift reasoning content
            if (
                (
                    api === "anthropic" &&
                    (c.reasoning_content || c.tool_calls)
                ) || (
                    api === "anthropic-ext-tools" &&
                    c.reasoning_content
                )
            ) {
                cc = {
                    role: c.role,
                    content: [{
                        type: "text",
                        text: c.content
                    }]
                };

                // Lift reasoning
                if (c.reasoning_content) {
                    (<iface.MessageContent[]> cc.content).unshift({
                        type: "thinking",
                        thinking: c.reasoning_content
                    });
                }

                // Lift tool calls
                if (api === "anthropic" && c.tool_calls) {
                    for (const tc of c.tool_calls) {
                        (<iface.MessageContent[]> cc.content).push({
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
        const cc: iface.Message = <any> {};
        Object.assign(cc, c);
        cc.content = [];
        if (cc.tool_calls)
            cc.tool_calls = cc.tool_calls.slice(0);

        if (api !== "openai" && c.reasoning_content) {
            cc.content.push(<any> {
                type: "thinking",
                thinking: c.reasoning_content
            });
            delete cc.reasoning_content;
        }

        for (const part of c.content) {
            let pp = <any> {};
            Object.assign(pp, part);
            delete pp._meta;

            // Audio and video is really just meant to be Base64
            if (
                part.type === "input_audio" ||
                part.type === "input_video"
            ) {
                let url: string;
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

                } else if (part.type === "tool_use") {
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

                } else if (part.type === "image") {
                    pp = {
                        type: "image_url",
                        image_url: {
                            url: part.source.url
                        }
                    };

                }

            } else { // anthropic
                if (part.type === "tool_use") {
                    if (api === "anthropic-ext-tools") {
                        cc.tool_calls = cc.tool_calls || [];
                        const tc = <iface.FunctionCall> {
                            type: "function",
                            id: part.id,
                            function: {
                                name: part.name,
                                arguments: part.input
                            }
                        };
                        if (part.call_id)
                            tc.call_id = part.call_id;
                        cc.tool_calls.push(tc);
                        continue;

                    } else {
                        pp = {
                            type: "tool_use",
                            id: part.id,
                            name: part.name,
                            input: JSON.parse(part.input)
                        };
                        if (part.call_id)
                            pp.call_id = part.call_id;

                    }

                } else if (part.type === "image_url") {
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
        if (
            cc.content.length === 1 &&
            cc.content[0].type === "text"
        ) {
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
export function deltaRegularize(delta: any): iface.MessageDelta | null {
    // Metadata
    if (!delta || delta.type === "message_start")
        return null;

    const ret = <iface.MessageDelta> {
        index: -1,
        content: <any> null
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

        } else if (delta.tool_calls) {
            if (delta.tool_calls.length !== 1) {
                throw new Error(
                    `Cannot accept multiple tool calls in one delta: ${JSON.stringify(delta)}`
                );
            }

            const tool_call = delta.tool_calls[0];
            const tc: iface.MessageContentTool = {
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

        } else if (typeof delta.content === "string") {
            ret.content = {
                type: "text",
                text: delta.content
            };

        } else {
            if (delta.content === null || Object.keys(delta).length === 0) {
                // Just a keepalive
                return null;
            }
            throw new Error(`Unrecognized OpenAI delta: ${JSON.stringify(delta)}`);

        }

        return ret;

    } else if (delta.type) {
        // Anthropic API
        if (delta.type === "content_block_start") {
            ret.index = delta.index;
            delta = delta.content_block;
        } else if (delta.type === "content_block_delta") {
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
                const tc = <iface.MessageContentTool> {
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
                    throw new Error(
                        `Unrecognized Anthropic tool call: ${JSON.stringify(delta)}`
                    );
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
