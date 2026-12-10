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
 * KAIL supports two APIs: OpenAI and Anthropic.
 */
export type AIAPI = "openai" | "anthropic";

/**
 * The core of everything: a message.
 */
export interface Message {
    role: "system" | "assistant" | "user" | "tool";
    reasoning_content?: string;
    content: string | MessageContent[];
    tool_calls?: FunctionCall[];
    tool_call_id?: string;

    /**
     * Arbitrary metadata for tools to use.
     */
    _meta?: any;

    /**
     * A custom addition meaning “hide this message”.
     */
    kail_hidden?: boolean;
}

/**
 * Text message content.
 */
export interface MessageContentText {
    type: "text";
    text: string;
}

/**
 * Thinking/reasoning message content, used only by the Anthropic API.
 */
export interface MessageContentThinking {
    type: "thinking";
    thinking: string;
}

/**
 * Tool-use content. Used by Anthropic API, not OpenAI API.
 */
export interface MessageContentTool {
    type: "tool_use";
    id: string;
    call_id?: string;
    name: string;
    input: string;
}

/**
 * Image message content (OpenAI format). In practice, image_url.url will always
 * be a data: URL.
 */
export interface MessageContentImageOpenAI {
    type: "image_url";
    image_url: {url: string};
}

/**
 * Image message content (Anthropic format). In practice, source.url will always
 * be a data: URL.
 */
export interface MessageContentImageAnthropic {
    type: "image";
    source: {
        type: "url",
        url: string
    };
}

/**
 * Audio message content. In practice, input_audio.url will always be a data:
 * URL.
 */
export interface MessageContentAudio {
    type: "input_audio";
    input_audio: {url: string};
}

/**
 * Video message content. In practice, input_video.url will always be a data:
 * URL.
 */
export interface MessageContentVideo {
    type: "input_video";
    input_video: {url: string};
}

/**
 * Pseudo-content, empty, not actually allowed on wire. Used only for deltas.
 */
export interface MessageContentNone {
    type: "none";
}

/**
 * All valid message types.
 */
export type MessageContent =
    MessageContentText |
    MessageContentThinking |
    MessageContentTool |
    MessageContentImageOpenAI |
    MessageContentImageAnthropic |
    MessageContentAudio |
    MessageContentVideo;


/**
 * A regularized delta to a message.
 */
export interface MessageDelta {
    /**
     * Content index to delta. -1 for latest.
     */
    index: number;

    /**
     * Changed content or tool call.
     */
    content: MessageContent | MessageContentTool | MessageContentNone;
}

/**
 * A function call from the AI.
 */
export interface FunctionCall {
    id: string;
    call_id?: string;
    type: string;
    function: {
        name: string;
        arguments: string;
    };
}

/**
 * A conversation is a sequence of messages and some metadata.
 */
export interface Conversation {
    id: number;
    name?: string;
    messages: Message[];
    _meta?: any;
    inProgress?: Message;
}

/**
 * Option tool actions.
 */
export interface ToolAction {
    /**
     * The actual response.
     */
    response: string | MessageContent[];

    /**
     * To set `_meta` on the response.
     */
    meta?: any;

    /**
     * To indicate that the tool changed previous messages in the conversation.
     */
    changedHistory?: boolean;
}

/**
 * All responses a tool is allowed.
 */
export type ToolResponse = string | MessageContent[] | ToolAction;

/**
 * Function type for client-side tools.
 */
export type ToolFunction =
    (conv: Conversation, arg: string) => Promise<ToolResponse>;

/**
 * Tool action for turn tools.
 */
export interface ToolTurnAction {
    /**
     * Set if this tool changed history.
     */
    changedHistory?: boolean;

    /**
     * Redo the turn.
     */
    redoTurn?: boolean;
}

/**
 * Function type for turn tools.
 */
export type ToolTurnFunction =
    (conv: Conversation) => Promise<ToolTurnAction | null>;

/**
 * Our side of tools: the actual function and its schema.
 */
export interface Tool {
    name: string;
    enabled: boolean;

    /**
     * Function used when an actual tool call invokes this tool.
     */
    function?: ToolFunction;

    /**
     * Function to call once per turn.
     */
    turn?: ToolTurnFunction;

    schema: any;
}

/**
 * A tool group. Used only for UI clarity.
 */
export interface ToolGroup {
    /**
     * The user-visible name, which might not be the internal ID.
     */
    name: string;

    /**
     * The tools in this group.
     */
    tools: Record<string, Tool>;
}

/**
 * The public interface for plugins, under the global name `KAIL`.
 */
export interface KAIL {
    /**
     * Hostname to use with `fetch` to connect to the server (and AI). Empty
     * string if `fetch("/...")` works.
     */
    host: string;

    /**
     * AI model to use.
     */
    model: string;

    /**
     * Registered tool groups.
     */
    toolGroups: Record<string, ToolGroup>;

    /**
     * Registered tools.
     */
    tools: Record<string, Tool>;

    /**
     * Register a tool group. Nothing more than a name for now.
     */
    registerToolGroup: (id: string, name: string) => unknown;

    /**
     * Register a tool.
     */
    registerTool: (group: string, tool: Tool) => unknown;

    /**
     * The client-side configuration, if in CLI.
     */
    cliConfig?: any;
};
