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

import * as chats from "./chats";
import { dce } from "./dom";
import * as events from "./events";
import * as iface from "./iface";
import * as proc from "./proc";
import "./public";
import * as ui from "./ui";

import * as smd from "streaming-markdown";

declare let KAIL: iface.KAIL;

// This is the web client, so the host is local
KAIL.host = "";


/**
 * Perform completion steps on this conversation. What exactly constitutes
 * completion steps depends on the conversation, but generally, a user message
 * expects a response, and an assistant message may want to use a tool.
 * @param conv  Conversation to complete
 */
export async function complete(conv: iface.Conversation) {
    chats.openConversation(conv);

    const turns: iface.ToolTurnFunction[] = [];
    for (const nm in KAIL.tools) {
        const tool = KAIL.tools[nm];
        if (tool.turn && tool.enabled)
            turns.push(tool.turn);
    }

    while (true) {
        const lastMessage = conv.messages[conv.messages.length-1];
        if (!lastMessage)
            break;

        // Check any turn tools
        {
            let changedHistory = false;
            let redo = false;
            for (const turn of turns) {
                const res = await turn(conv);
                if (res) {
                    if (res.changedHistory)
                        changedHistory = true;
                    if (res.redoTurn) {
                        redo = true;
                        break;
                    }
                }
            }
            if (changedHistory) {
                await chats.convPush(conv, null);
                if (ui.currentConversation === conv)
                    ui.setCurrentConversation(conv);
            }
            if (redo)
                continue;
        }

        // Collect tool calls
        let toolCalls: (iface.FunctionCall | iface.MessageContentTool)[] | null = null;
        if (lastMessage.role === "assistant") {
            toolCalls = [];
            if (typeof lastMessage.content !== "string") {
                toolCalls.push.apply(
                    toolCalls,
                    lastMessage.content.filter(x => x.type === "tool_use")
                );
            }
            if (lastMessage.tool_calls) {
                toolCalls.push.apply(
                    toolCalls,
                    lastMessage.tool_calls
                );
            }
        }

        if (
            lastMessage.role === "user" ||
            lastMessage.role === "tool"
        ) {
            if (ui.manualMode)
                break;

            // Need assistant completion
            if (!await completeAssistant(conv))
                break;

        } else if (toolCalls && toolCalls.length) {
            // Assistant message, but with function calls
            for (const tca of toolCalls) {
                // Regularize
                let id: string;
                let name: string;
                let args: string;

                if ((<iface.FunctionCall> tca).function) {
                    const tc = <iface.FunctionCall> tca;
                    id = tc.id;
                    name = tc.function.name;
                    args = tc.function.arguments;
                } else {
                    const tc = <iface.MessageContentTool> tca;
                    id = tc.id;
                    name = tc.name;
                    args = tc.input;
                }

                const tool = KAIL.tools[name];

                const msg: iface.Message = {
                    role: "tool",
                    tool_call_id: id,
                    content: ""
                };

                if (lastMessage.kail_hidden)
                    msg.kail_hidden = true;

                // Make the message box early so that it doesn't seem stuck
                let loadingBox: ReturnType<typeof ui.mkMsgBox> | null = null;
                if (ui.currentConversation === conv) {
                    loadingBox = ui.mkMsgBox(conv, msg);
                    loadingBox.body.innerText = "...";
                    await loadingBox.load;
                    ui.messages.scrollTop = ui.messages.scrollHeight;
                }

                const p = (async () => {
                    if (tool) {
                        try {
                            return await tool.function!(conv, args);
                        } catch (ex) {
                            return `ERROR: ${ex}`;
                        }
                    } else {
                        return "";
                    }
                })();

                const stopP = new Promise<string>(res => {
                    ui.stop(() => res("ERROR: Canceled"));
                });

                const toolRes = await Promise.race([p, stopP]);
                let changedHistory = false;
                if ((<iface.ToolAction> toolRes).response) {
                    const act = <iface.ToolAction> toolRes;
                    msg.content = act.response;
                    if (act.meta)
                        msg._meta = act.meta;
                    changedHistory = !!act.changedHistory;
                } else {
                    msg.content = <any> toolRes;
                }
                ui.stop(null);

                /* MCP is allowed to send some alt formats that we don't/can't
                 * support. */
                if (msg.content instanceof Array) {
                    for (let pi = 0; pi < msg.content.length; pi++) {
                        const part = <any> msg.content[pi];
                        if (part.type === "image") {
                            part.type = "image_url";
                            part.image_url = {
                                url: `data:${part.mimeType};base64,${part.data}`
                            };
                            delete part.mimeType;
                            delete part.data;

                        } else if (part.type === "audio") {
                            part.type = "input_audio";
                            part.input_audio = {
                                url: `data:${part.mimeType};base64,${part.data}`
                            };
                            delete part.mimeType;
                            delete part.data;

                        } else if (part.type === "resource_link") {
                            msg.content.splice(pi, 1);
                            pi--;

                        }
                    }
                }

                await chats.convPush(conv, msg);

                if (changedHistory && ui.currentConversation === conv) {
                    // Change all boxes
                    ui.setCurrentConversation(conv);

                } else {
                    // Just fix the current one
                    if (loadingBox)
                        loadingBox.box.remove();
                    if (ui.currentConversation === conv) {
                        const box = ui.mkMsgBox(conv, msg);
                        await box.load;
                        ui.messages.scrollTop = ui.messages.scrollHeight;
                    }

                }
            }

        } else {
            // Complete
            break;

        }
    }

    chats.closeConversation(conv);
}

/**
 * Complete an assistant message (call the AI) and handle streaming response.
 * @param conv  Conversation to complete
 * @returns True if completion succeeded, false if cancelled or failed
 */
async function completeAssistant(conv: iface.Conversation) {
    const msg = conv.inProgress = <iface.Message> {
        role: "assistant",
        content: []
    };

    let cursor: HTMLElement | null = null;
    let box: ReturnType<typeof ui.mkMsgBox> | null = null;
    let smdNode: HTMLElement | null = null;
    let smdRender: smd.Default_Renderer | null = null;
    let smdParser: smd.Parser | null = null;
    let toolCalls: iface.MessageContentTool[] = [];
    let currentToolCall: iface.MessageContentTool | null = null;
    let forcingName = false;

    function customCursor(f: any) {
        return function(data: any) {
            try {
                cursor!.remove();
            } catch (ex) {}
            const ret = f.apply(void 0, arguments);
            try {
                data.nodes[data.index].appendChild(cursor);
            } catch (ex) {}
            return ret;
        };
    }

    function mkSMD(node: HTMLElement) {
        smdRender = smd.default_renderer(node);
        smdRender.add_token = customCursor(smd.default_add_token);
        smdRender.end_token = customCursor(smd.default_end_token);
        smdRender.add_text = customCursor(smd.default_add_text);
        smdParser = smd.parser(smdRender);
        smdNode = node;
    }

    function getCursor() {
        cursor = ui.cursor;
        if (!cursor) {
            box = ui.mkMsgBox(conv, msg);

            cursor = dce("span");
            cursor.className = "streaming-cursor";
            ui.setCursor(cursor);
            box.body.appendChild(cursor);

            mkSMD(box.body);
        }
    }

    function moveCursor(to: HTMLElement) {
        smd.parser_end(smdParser!);
        to.appendChild(cursor!);
        mkSMD(to);
    }

    function insertAtCursor(text: string, tool = false) {
        if (tool) {
            const lines = text.split("\n");
            for (let li = 0; li < lines.length; li++) {
                const line = lines[li];
                if (li > 0)
                    cursor!.insertAdjacentHTML("beforebegin", "<br/>");
                cursor!.insertAdjacentText("beforebegin", line);
            }
        } else {
            smd.parser_write(smdParser!, text);
        }
    }

    if (conv === ui.currentConversation) {
        getCursor();
        ui.messages.scrollTop = ui.messages.scrollHeight;
    }


    try {
        const api: iface.AIAPI = ui.settings.useOpenAIAPI.checked
            ? "openai" : "anthropic";
        const inputMessages = await proc.dataFixup(conv.messages, api);

        // Set up our query with the settings
        const req: any = {
            model: KAIL.model,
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

            req.max_tokens = 1024*1024*1024;
        } else if (api === "openai") {
            req.tools = Object.values(KAIL.tools)
                .filter(x => x.function && x.enabled)
                .map(x => x.schema);
        } else throw Error("unreachable");

        // Force naming
        if (
            !conv.name &&
            ui.settings.forceName.checked &&
            KAIL.tools["set_chat_name"] &&
            KAIL.tools["set_chat_name"].enabled
        ) {
            // Force the AI to set a chat title first
            req.tool_choice = (api === "openai")
                ? "required"
                : {"type": "tool", "name": "set_chat_name"};

            if (conv.messages.findIndex(x => x.role === "assistant") >= 0) {
                /* It just used some other tool, so really *force it* to name
                 * the chat */
                if (api === "openai") {
                    req.tools = req.tools.filter(
                        (x: any) => x.function.name === "set_chat_name"
                    );
                } else {
                    req.tools = req.tools.filter(
                        (x: any) => x.name === "set_chat_name"
                    );
                }
                req.thinking_budget_tokens =
                    req.reasoning_budget_tokens =
                    0;
                req.max_completion_tokens = 1024;
                req.chat_template_kwargs = {
                    enable_thinking: false
                };
                msg.kail_hidden = true;
                forcingName = true;
            }
        }

        // Other request parameters
        {
            const reqParams = ui.settings.reqParams.value.trim();
            if (reqParams)
                Object.assign(req, JSON.parse(reqParams));
        }
        const bili = ui.settings.useBili.checked ? "/bili" : "";


        // Prepare for stopping
        const abortC = new AbortController();
        ui.stop(() => abortC.abort());

        // Query the AI
        const reqInit: RequestInit = {
            signal: abortC.signal,
            method: "POST",
            headers: {
                "content-type": "application/json"
            },
            body: JSON.stringify(req)
        };
        const apiTarget = (api === "openai") ? "chat/completions" : "messages";
        let f = await fetch(`${KAIL.host}${bili}/v1/${apiTarget}`, reqInit);

        if (f.status === 413 /* content too large */) {
            // Try lossy
            req.messages = await proc.lossyConversation(inputMessages);
            reqInit.body = JSON.stringify(req);
            f = await fetch(`${KAIL.host}${bili}/v1/${apiTarget}`, reqInit);
        }

        if (f.status < 200 || f.status >= 300) {
            let detail = null;
            try {
                detail = await f.json();
            } catch (ex) {}
            throw Error(`${f.status} ${f.statusText}: ${JSON.stringify(detail)}`);
        }

        // Get and stream the content
        let input = "";
        const tdr = new TextDecoderStream();
        f.body!.pipeTo(tdr.writable);
        for await (const chunk of tdr.readable) {
            input += chunk;
            const lines = input.split("\n");
            input = lines.pop()!;
            for (const line of lines) {
                if (!line || line[0] === ":") continue;
                const parts = /^([^:]*): *(.*)/.exec(line);
                if (!parts) {
                    throw Error(
                        `Invalid data from completion server: ${JSON.stringify(line)}`
                    );
                }
                if (parts[1] !== "data") continue;
                if (parts[2][0] === "[") continue;
                const delta = proc.deltaRegularize(JSON.parse(parts[2]));
                if (!delta)
                    continue;

                // To handle scrolling non-aggressively
                const scrolledToBottom =
                    ui.messages.scrollHeight -
                    ui.messages.scrollTop -
                    ui.messages.clientHeight <= 4;

                // Get out the current content part
                let contentPart: iface.MessageContent;
                if (
                    delta.content.type !== "none" &&
                    (api !== "openai" || delta.content.type !== "tool_use")
                ) {
                    const content = <iface.MessageContent[]> msg.content;

                    let idx = delta.index;
                    if (idx < 0) {
                        /* Check if we should be using the last one or making a
                         * new one. */
                        if (
                            msg.content.length > 0 &&
                            (
                                delta.content.type === "thinking" ||
                                delta.content.type === "text" ||
                                delta.content.type === "tool_use"
                            )
                        ) {
                            idx = msg.content.length - 1;
                            contentPart = content[idx];
                            if (contentPart.type !== delta.content.type)
                                idx++;
                        } else {
                            idx = msg.content.length;
                        }
                    }

                    // Get up to this part
                    while (idx > msg.content.length) {
                        (<iface.MessageContent[]> msg.content).push({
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

                        } else if (delta.content.type === "text") {
                            content.push({
                                type: "text",
                                text: ""
                            });

                        } else if (delta.content.type === "tool_use") {
                            content.push({
                                type: "tool_use",
                                id: "",
                                name: "",
                                input: ""
                            });

                        } else {
                            content.push(delta.content);

                            /* We've already consumed this content, so don't try to
                             * re-append it. */
                            delta.content = {
                                type: "none"
                            };

                        }
                    }

                    contentPart = content[idx];
                }

                // Append this delta, whatever it may be
                switch (delta.content.type) {
                    case "thinking":
                        if (conv === ui.currentConversation) {
                            getCursor();
                            let node = <HTMLElement> cursor!.parentNode;
                            let inReasoning = false;
                            while (node) {
                                if (
                                    node.classList &&
                                    node.classList.contains("collapsible-body-reasoning")
                                ) {
                                    inReasoning = true;
                                    break;
                                }
                                node = <HTMLElement> node.parentNode;
                            }
                            if (!inReasoning) {
                                const rbox = ui.mkCollapsible("reasoning");
                                box!.body.appendChild(rbox.box);
                                moveCursor(rbox.body);
                            }
                            insertAtCursor(delta.content.thinking);
                        }

                        (<iface.MessageContentThinking> contentPart!).thinking +=
                            delta.content.thinking;
                        break;

                    case "tool_use":
                    {
                        // For tool use we need to do our own selection
                        let tc = <iface.MessageContentTool> contentPart!;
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
                                (<iface.MessageContent[]> msg.content).push(tc);
                            }
                            tc = toolCalls[delta.index];
                        }

                        // We need to detect when we've changed tools by ID
                        if (
                            delta.content.id && tc.id &&
                            delta.content.id !== tc.id
                        ) {
                            tc = {
                                type: "tool_use",
                                id: "",
                                name: "",
                                input: ""
                            };
                            (<iface.MessageContent[]> msg.content).push(tc);
                        }

                        if (delta.content.id)
                            tc.id += delta.content.id;
                        if (delta.content.call_id) {
                            tc.call_id = tc.call_id || "";
                            tc.call_id += delta.content.call_id;
                        }
                        if (delta.content.name)
                            tc.name += delta.content.name;
                        if (delta.content.input)
                            tc.input += delta.content.input;

                        if (conv === ui.currentConversation && tc.name) {
                            getCursor();
                            if (tc !== currentToolCall) {
                                // No tool call content yet, so make the box
                                const tbox = ui.mkCollapsible(
                                    "tool-use", `: ${tc.name}`
                                );
                                box!.body.appendChild(tbox.box);
                                moveCursor(tbox.body);
                            }
                            if (delta.content.input)
                                insertAtCursor(delta.content.input, true);
                        }

                        currentToolCall = tc;
                        break;
                    }

                    case "text":
                        if (conv === ui.currentConversation) {
                            getCursor();
                            if (smdNode !== box!.body) {
                                /* There was reasoning, so put the cursor out of the
                                 * reasoning box */
                                moveCursor(box!.body);
                            }
                            insertAtCursor(delta.content.text);
                        }

                        (<iface.MessageContentText> contentPart!).text +=
                            delta.content.text;
                        break;

                    case "none":
                        // Introduced by our own system
                        break;

                    default:
                        throw new Error(`Unexpected delta type ${delta.content.type}`);
                }

                // Conditionally keep it scrolled
                if (scrolledToBottom) {
                    ui.messages.scrollTop = ui.messages.scrollHeight;
                    await new Promise(res => setTimeout(res, 0));
                    ui.messages.scrollTop = ui.messages.scrollHeight;
                }
            }
        }

        if (cursor)
            (<any> cursor).remove();

    } catch (ex) {
        msg.role = "system";
        (<iface.MessageContent[]> msg.content).push({
            type: "text",
            text: `\n\nERROR: ${ex}`
        });

    }

    ui.stop(null);
    ui.setCursor(null);

    if (conv.inProgress) {
        let msg = conv.inProgress;
        delete conv.inProgress;

        /* Our deltas always make Anthropic-style messages. Regularize them back to
         * OpenAI if we're not on the Anthropic API. */
        if (ui.settings.useOpenAIAPI.checked)
            msg = proc.dataFixup([msg], "openai")[0];

        if (forcingName) {
            if (msg.role === "system" || !msg.tool_calls || !msg.tool_calls.length) {
                /* We were forcing a name and it crashed. Probably the model
                 * cannot be forced to call a tool. Use a default name and move
                 * on. */
                conv.name = conv.name || "Untitled chat";
                events.dispatch("conversation.name", {conv});
                msg.role = "tool"; // So that it will still complete
                msg.kail_hidden = true;
            }
        }

        await chats.convPush(conv, msg);

        if (box)
            box.box.remove();

        if (ui.currentConversation === conv) {
            const box = ui.mkMsgBox(conv, msg);
            await box.load;
            ui.messages.scrollTop = ui.messages.scrollHeight;
        }

        return true;
    }

    return false;
}
