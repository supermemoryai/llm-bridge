import { generateId } from "../../helpers/utils"
import { GeminiBody } from "../../types/providers"
import {
  UniversalBody,
  UniversalContent,
  UniversalMessage,
  UniversalRole,
  UniversalTool,
} from "../../types/universal"
import {
  getUniversalStopSequences,
  normalizeStopSequences,
  toUniversalToolChoice,
  universalToolChoiceToGoogle,
} from "../translation-utils"

// Gemini only supports a subset of JSON Schema. Strip fields it rejects.
const UNSUPPORTED_SCHEMA_KEYS = new Set([
  "$schema", "$id", "$ref", "$comment", "$defs", "definitions",
  "additionalProperties", "patternProperties", "propertyNames", "unevaluatedProperties",
  "const", "oneOf", "allOf", "not", "prefixItems",
  "if", "then", "else",
  "exclusiveMinimum", "exclusiveMaximum",
  "dependentSchemas", "dependentRequired",
  "contentEncoding", "contentMediaType", "contentSchema",
  "deprecated", "readOnly", "writeOnly", "examples", "default",
])

function stripUnsupportedSchemaFields(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(stripUnsupportedSchemaFields)
  if (obj && typeof obj === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(obj)) {
      if (!UNSUPPORTED_SCHEMA_KEYS.has(k)) {
        out[k] = stripUnsupportedSchemaFields(v)
      }
    }
    return out
  }
  return obj
}

function mapThinkingLevel(level: string | undefined): "low" | "medium" | "high" | undefined {
  if (!level) return undefined
  if (level === "minimal" || level === "low") return "low"
  if (level === "medium") return "medium"
  if (level === "high") return "high"
  return undefined
}

function parseGoogleContent(parts: any[]): UniversalContent[] {
  if (!parts) return []

  return parts.map((part) => {
    // Handle thought parts before regular text
    if (part.thought === true && part.text) {
      return {
        _original: { provider: "google", raw: part },
        thinking: part.text,
        type: "thinking" as const,
      }
    }
    if (part.text) {
      return {
        _original: { provider: "google", raw: part },
        text: part.text,
        type: "text" as const,
      }
    }
    if (part.inlineData) {
      const mimeType = part.inlineData.mimeType
      if (mimeType.startsWith("image/")) {
        return {
          _original: { provider: "google", raw: part },
          media: {
            data: part.inlineData.data,
            mimeType: mimeType,
            ...(part.inlineData.displayName ? { fileName: part.inlineData.displayName } : {}),
          },
          type: "image" as const,
        }
      }
      if (mimeType.startsWith("audio/")) {
        return {
          _original: { provider: "google", raw: part },
          media: {
            data: part.inlineData.data,
            mimeType: mimeType,
            ...(part.inlineData.displayName ? { fileName: part.inlineData.displayName } : {}),
          },
          type: "audio" as const,
        }
      }
      if (mimeType.startsWith("video/")) {
        return {
          _original: { provider: "google", raw: part },
          media: {
            data: part.inlineData.data,
            mimeType: mimeType,
            ...(part.inlineData.displayName ? { fileName: part.inlineData.displayName } : {}),
          },
          type: "video" as const,
        }
      }
      if (mimeType === "application/pdf" || mimeType.includes("document")) {
        return {
          _original: { provider: "google", raw: part },
          media: {
            data: part.inlineData.data,
            fileName: part.inlineData.displayName || part.fileName || "document.pdf",
            mimeType: mimeType,
          },
          type: "document" as const,
        }
      }
    } else if (part.fileData) {
      return {
        _original: { provider: "google", raw: part },
        media: {
          fileName: part.fileData.fileName || "document",
          fileUri: part.fileData.fileUri,
          mimeType: part.fileData.mimeType,
        },
        type: "document" as const,
      }
    } else if (part.functionCall) {
      return {
        _original: { provider: "google", raw: part },
        tool_call: {
          arguments: part.functionCall.args,
          id: part.functionCall.id || generateId(),
          metadata: {
            args: part.functionCall.args,
          },
          name: part.functionCall.name,
        },
        type: "tool_call" as const,
      }
    } else if (part.functionResponse) {
      return {
        _original: { provider: "google", raw: part },
        tool_result: {
          name: part.functionResponse.name,
          result: part.functionResponse.response,
          tool_call_id: part.functionResponse.id || `call_${part.functionResponse.name}`,
          metadata: {
            response: part.functionResponse.response,
          },
        },
        type: "tool_result" as const,
      }
    }

    return {
      _original: { provider: "google", raw: part },
      text: JSON.stringify(part),
      type: "text" as const,
    }
  })
}

export function googleToUniversal(body: GeminiBody): UniversalBody<"google"> {
  const universalMessages: UniversalMessage<"google">[] = (
    body.contents || []
  ).map((content, index) => ({
    content: parseGoogleContent(content.parts),
    id: generateId(),
    metadata: {
      originalIndex: index,
      parts_metadata: content.parts,
      provider: "google",
    },
    role:
      content.role === "model" ? "assistant" : (content.role as UniversalRole),
  }))

  // Extract tools from function declarations
  const tools: UniversalTool[] = []
  if (body.tools && Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if ("functionDeclarations" in tool && tool.functionDeclarations) {
        for (const fn of tool.functionDeclarations) {
          tools.push({
            _original: { provider: "google", raw: fn },
            description: fn.description || "",
            metadata: {
              function_declarations: fn,
            },
            name: fn.name,
            parameters: fn.parameters || {},
          })
        }
      }
    }
  }

  // Extract system prompt
  let systemPrompt: string | undefined
  if (
    body.systemInstruction &&
    typeof body.systemInstruction === "object" &&
    "parts" in body.systemInstruction &&
    Array.isArray(body.systemInstruction.parts)
  ) {
    systemPrompt = body.systemInstruction.parts
      .filter((part: any) => part.text)
      .map((part: any) => part.text)
      .join(" ")
  }

  // Parse thinking config (nested inside generationConfig per Gemini API)
  const thinkingConfig = (body.generationConfig as any)?.thinkingConfig
    || (body as any).thinkingConfig // fallback for old top-level format
  const thinking = thinkingConfig
    ? {
        enabled: true,
        budget_tokens: thinkingConfig.thinkingBudget,
        effort: mapThinkingLevel(thinkingConfig.thinkingLevel),
      }
    : undefined

  // Parse structured output from responseMimeType/responseSchema
  const structured_output =
    body.generationConfig?.responseMimeType === "application/json" && body.generationConfig?.responseSchema
      ? {
          type: "json_schema" as const,
          json_schema: {
            name: "response",
            schema: body.generationConfig.responseSchema as Record<string, unknown>,
          },
        }
      : body.generationConfig?.responseMimeType === "application/json"
      ? { type: "json_object" as const }
      : undefined

  // Detect built-in tools
  const builtinTools = body.tools && Array.isArray(body.tools)
    ? body.tools.filter((t: any) =>
        'urlContext' in t || 'googleSearch' in t || 'codeExecution' in t
      )
    : undefined

  return {
    _original: { provider: "google", raw: body },
    max_tokens: body.generationConfig?.maxOutputTokens,
    messages: universalMessages,
    model: (body as any).model || "gemini-pro",
    provider: "google",
    provider_params: {
      generation_config: body.generationConfig,
      ...(body.safetySettings ? { safety_settings: body.safetySettings } : {}),
      ...(builtinTools && builtinTools.length > 0 ? { builtin_tools: builtinTools } : {}),
    },
    stop_sequences: normalizeStopSequences(body.generationConfig?.stopSequences),
    stream: false,
    structured_output,
    system: systemPrompt, // Streaming is handled differently in Google
    temperature: body.generationConfig?.temperature,
    thinking,
    tool_choice: toUniversalToolChoice(body.toolConfig?.functionCallingConfig),
    tools: tools.length > 0 ? tools : undefined,
    top_p: body.generationConfig?.topP,
  }
}

function hasMessagesBeenModified(universal: UniversalBody<"google">): boolean {
  if (!universal._original?.raw) return true

  const originalBody = universal._original.raw as GeminiBody
  const originalMessages = originalBody.contents || []

  // Check if message count changed
  if (originalMessages.length !== universal.messages.length) return true

  // Check if any messages have contextInjection metadata (indicates injection)
  const hasInjectedMessages = universal.messages.some(m =>
    m.metadata.contextInjection ||
    m.metadata.originalIndex === undefined // New messages without originalIndex
  )

  return hasInjectedMessages
}

export function universalToGoogle(
  universal: UniversalBody<"google">,
): GeminiBody {
  // If we have the original and no modifications, we can reconstruct perfectly
  if (universal._original?.provider === "google" && !hasMessagesBeenModified(universal)) {
    return universal._original.raw as GeminiBody
  }

  // Separate system and developer messages from regular messages
  const systemMessages = universal.messages.filter(msg => msg.role === "system")
  const developerMessages = universal.messages.filter(msg => msg.role === "developer")
  const regularMessages = universal.messages.filter(msg => msg.role !== "system" && msg.role !== "developer")

  // Build tool_call_id -> name lookup (Anthropic tool_results lack the name; OpenAI stores tool_calls at message level)
  const toolNameMap = new Map<string, string>()
  for (const msg of regularMessages) {
    for (const c of msg.content) {
      if (c.type === "tool_call" && c.tool_call) {
        toolNameMap.set(c.tool_call.id, c.tool_call.name)
      }
    }
    for (const tc of msg.tool_calls || []) {
      toolNameMap.set(tc.id, tc.name)
    }
  }

  // Convert universal messages back to Google format
  const contents = regularMessages.map((msg) => ({
    parts: msg.content.map((content) => {
      if (content._original?.provider === "google") {
        // Try to use the original format if it's valid for Google
        const originalRaw = content._original.raw
        if (typeof originalRaw === 'object' && originalRaw !== null && 'text' in originalRaw) {
          return originalRaw
        }
        // If _original.raw is not in the expected Google format (e.g., it's a string or invalid object),
        // gracefully fall through to generate the format from the universal content
        // This handles cases where context injection creates _original fields with string values
      }

      // Handle thinking content before text
      if (content.type === "thinking") {
        return { thought: true, text: content.thinking || "" }
      }
      if (content.type === "redacted_thinking") {
        // Redacted thinking can't be reconstructed; emit an empty thought marker
        return { thought: true, text: "" }
      }
      if (content.type === "text") {
        return { text: content.text }
      }
      if (content.type === "image") {
        return {
          inlineData: {
            data: content.media!.data,
            mimeType: content.media!.mimeType || "image/jpeg",
            ...(content.media?.fileName ? { displayName: content.media.fileName } : {}),
          },
        }
      }
      if (content.type === "audio") {
        return {
          inlineData: {
            data: content.media!.data,
            mimeType: content.media!.mimeType || "audio/mp3",
            ...(content.media?.fileName ? { displayName: content.media.fileName } : {}),
          },
        }
      }
      if (content.type === "video") {
        return {
          inlineData: {
            data: content.media!.data,
            mimeType: content.media!.mimeType || "video/mp4",
            ...(content.media?.fileName ? { displayName: content.media.fileName } : {}),
          },
        }
      }
      if (content.type === "document") {
        // Prefer fileData when a URI is available (e.g. Google Cloud Storage)
        if (content.media?.fileUri) {
          return {
            fileData: {
              fileUri: content.media.fileUri,
              mimeType: content.media.mimeType || "application/pdf",
            },
          }
        }
        return {
          inlineData: {
            data: content.media!.data,
            mimeType: content.media!.mimeType || "application/pdf",
            ...(content.media?.fileName ? { displayName: content.media.fileName } : {}),
          },
        }
      }
      if (content.type === "tool_call") {
        return {
          functionCall: {
            args: content.tool_call!.arguments,
            name: content.tool_call!.name,
          },
        }
      }
      if (content.type === "tool_result") {
        // Gemini requires response to be a plain JSON object (protobuf Struct)
        const raw = content.tool_result!.result
        let response: Record<string, unknown>
        if (typeof raw === "string") {
          response = { output: raw }
        } else if (Array.isArray(raw)) {
          // Anthropic sends content block arrays — flatten text out
          const text = raw
            .map((b: any) => (typeof b === "string" ? b : b.text || JSON.stringify(b)))
            .join("\n")
          response = { output: text }
        } else if (raw && typeof raw === "object") {
          response = raw as Record<string, unknown>
        } else {
          response = { output: JSON.stringify(raw) }
        }
        const toolName = content.tool_result!.name
          || toolNameMap.get(content.tool_result!.tool_call_id) || "unknown"
        return {
          functionResponse: {
            id: content.tool_result!.tool_call_id,
            name: toolName,
            response,
          },
        }
      }

      // Fallback
      return { text: JSON.stringify(content) }
    }) as any,
    role: msg.role === "assistant" ? "model" : msg.role === "tool" ? "user" : msg.role,
  }))

  // Append message-level tool_calls as functionCall parts (cross-provider: OpenAI stores them at message level)
  for (let i = 0; i < regularMessages.length; i++) {
    const msg = regularMessages[i]
    if (msg.tool_calls && msg.tool_calls.length > 0) {
      const existingParts = contents[i]?.parts || []
      // Only add if not already present in content (avoid duplicates)
      if (!existingParts.some((p: any) => p.functionCall)) {
        contents[i] = {
          ...contents[i],
          parts: [
            ...existingParts,
            ...msg.tool_calls.map((tc) => ({
              functionCall: { id: tc.id, name: tc.name, args: tc.arguments },
            })),
          ],
        }
      }
    }
  }

  // Coalesce consecutive tool responses into a single user turn with multiple functionResponse parts
  const coalescedContents: typeof contents = []
  for (let i = 0; i < regularMessages.length; i++) {
    const entry = contents[i]
    if (
      regularMessages[i]?.role === "tool" &&
      i > 0 &&
      regularMessages[i - 1]?.role === "tool" &&
      coalescedContents.length > 0
    ) {
      const prev = coalescedContents[coalescedContents.length - 1]
      prev.parts = [...(prev.parts || []), ...(entry.parts || [])]
    } else {
      coalescedContents.push(entry)
    }
  }

  const result: GeminiBody = {
    contents: coalescedContents as any,
  }

  // Add system instruction if present
  const systemParts: any[] = []

  // Add system from universal.system field
  if (universal.system) {
    const systemContent =
      typeof universal.system === "string"
        ? universal.system
        : universal.system.content

    systemParts.push({ text: systemContent })
  }

  // Add system messages from messages array
  if (systemMessages.length > 0) {
    for (const systemMsg of systemMessages) {
      for (const content of systemMsg.content) {
        if (content.type === "text") {
          systemParts.push({ text: content.text })
        }
        // Note: Google system instructions only support text content
      }
    }
  }

  // Add developer messages to system parts (Google doesn't have a developer role)
  if (developerMessages.length > 0) {
    for (const devMsg of developerMessages) {
      for (const content of devMsg.content) {
        if (content.type === "text") {
          systemParts.push({ text: content.text })
        }
      }
    }
  }

  if (systemParts.length > 0) {
    result.systemInstruction = {
      parts: systemParts,
    } as any
  }

  // Add generation config
  const stopSequences = getUniversalStopSequences(universal)
  if (
    universal.temperature !== undefined ||
    universal.max_tokens !== undefined ||
    universal.top_p !== undefined ||
    stopSequences !== undefined
  ) {
    result.generationConfig = {
      maxOutputTokens: universal.max_tokens,
      ...(stopSequences ? { stopSequences } : {}),
      temperature: universal.temperature,
      topP: universal.top_p,
    }
  }

  // Add tools if present
  if (universal.tools) {
    result.tools = [
      {
        functionDeclarations: universal.tools.map((tool) => {
          if (tool._original?.provider === "google") {
            return tool._original.raw as any
          }

          return {
            description: tool.description,
            name: tool.name,
            parameters: stripUnsupportedSchemaFields(tool.parameters),
          }
        }),
      },
    ]
  }

  // Add tool config
  if (universal.tool_choice !== undefined) {
    result.toolConfig = universalToolChoiceToGoogle(universal.tool_choice)
  }

  // Pass through built-in tools
  if (universal.provider_params?.builtin_tools) {
    result.tools = [
      ...(result.tools || []),
      ...(Array.isArray(universal.provider_params.builtin_tools) ? universal.provider_params.builtin_tools : []),
    ]
  }

  // Add provider-specific params
  if (universal.provider_params) {
    if (universal.provider_params.generation_config) {
      result.generationConfig = {
        ...result.generationConfig,
        ...universal.provider_params.generation_config,
      }
    }
    if (universal.provider_params.safety_settings) {
      result.safetySettings = universal.provider_params.safety_settings as any
    }
  }

  // Write back thinking config (nested inside generationConfig)
  // Gemini caps thinkingBudget at 24576 — clamp any larger value from other providers
  if (universal.thinking?.enabled) {
    const GEMINI_MAX_THINKING_BUDGET = 24576
    result.generationConfig = {
      ...result.generationConfig,
      thinkingConfig: {
        ...(universal.thinking.budget_tokens
          ? { thinkingBudget: Math.min(universal.thinking.budget_tokens, GEMINI_MAX_THINKING_BUDGET) }
          : {}),
        ...(universal.thinking.effort ? { thinkingLevel: universal.thinking.effort } : {}),
      },
    } as any
  }

  // Write back structured output as responseMimeType/responseSchema
  if (universal.structured_output) {
    result.generationConfig = {
      ...result.generationConfig,
      responseMimeType: "application/json",
      ...(universal.structured_output.json_schema?.schema
        ? { responseSchema: universal.structured_output.json_schema.schema }
        : {}),
    } as any
  }

  return result
}
