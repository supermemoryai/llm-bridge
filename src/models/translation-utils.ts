import type { UniversalBody } from "../types/universal"

export type UniversalToolChoice = UniversalBody["tool_choice"]

/**
 * Normalize stop sequences across providers (OpenAI `stop`, Anthropic `stop_sequences`, Google `generationConfig.stopSequences`).
 */
export function normalizeStopSequences(
  stop?: string | string[] | null,
): string[] | undefined {
  if (typeof stop === "string") {
    return stop.length > 0 ? [stop] : undefined
  }
  if (Array.isArray(stop) && stop.length > 0) {
    return stop
  }
  return undefined
}

/**
 * Normalize any provider-specific `tool_choice` / `toolConfig` value into the universal representation.
 */
export function toUniversalToolChoice(
  raw: unknown,
  options?: { preserveLegacyAnyString?: boolean },
): UniversalToolChoice | undefined {
  if (raw === undefined || raw === null) {
    return undefined
  }

  if (typeof raw === "string") {
    if (raw === "any") {
      return options?.preserveLegacyAnyString ? ("any" as any) : "required"
    }
    if (raw === "auto" || raw === "required" || raw === "none") {
      return raw
    }
    const lower = raw.toLowerCase()
    if (lower === "any") return "required"
    if (lower === "auto" || lower === "none") return lower
    return raw as UniversalToolChoice
  }

  if (typeof raw === "object") {
    const obj = raw as Record<string, any>

    // Google FunctionCallingConfig: { mode, allowedFunctionNames }
    if ("mode" in obj) {
      if (
        Array.isArray(obj.allowedFunctionNames) &&
        obj.allowedFunctionNames.length === 1
      ) {
        return { name: obj.allowedFunctionNames[0] }
      }
      const mode = typeof obj.mode === "string" ? obj.mode.toUpperCase() : ""
      if (mode === "AUTO") return "auto"
      if (mode === "ANY") return "required"
      if (mode === "NONE") return "none"
      return undefined
    }

    // OpenAI Chat Completions: { type: "function", function: { name } }
    if (obj.type === "function" && obj.function && typeof obj.function.name === "string") {
      return { name: obj.function.name }
    }

    // Anthropic: { type: "auto" | "any" | "none" | "tool", name? }
    if (obj.type === "auto") return "auto"
    if (obj.type === "any") return "required"
    if (obj.type === "none") return "none"
    if (typeof obj.name === "string") {
      return { name: obj.name }
    }
  }

  return undefined
}

function extractToolChoiceName(toolChoice: unknown): string | undefined {
  if (!toolChoice || typeof toolChoice !== "object") return undefined
  const obj = toolChoice as Record<string, any>
  if (typeof obj.name === "string") return obj.name
  if (obj.type === "function" && obj.function && typeof obj.function.name === "string") {
    return obj.function.name
  }
  return undefined
}

export function universalToolChoiceToOpenAI(toolChoice: unknown): any {
  if (toolChoice === undefined || toolChoice === null) return undefined

  const name = extractToolChoiceName(toolChoice)
  if (name) {
    return { type: "function", function: { name } }
  }

  if (typeof toolChoice === "string") {
    if (toolChoice === "any") return "required"
    return toolChoice
  }

  if (typeof toolChoice === "object") {
    const obj = toolChoice as Record<string, any>
    if (obj.type === "auto" || obj.type === "none") return obj.type
    if (obj.type === "any") return "required"
  }

  return toolChoice
}

export function universalToolChoiceToAnthropic(toolChoice: unknown): any {
  if (toolChoice === undefined || toolChoice === null) return undefined

  const name = extractToolChoiceName(toolChoice)
  if (name) {
    return { type: "tool", name }
  }

  if (typeof toolChoice === "string") {
    if (toolChoice === "required" || toolChoice === "any") {
      return { type: "any" }
    }
    return { type: toolChoice }
  }

  return toolChoice
}

export function universalToolChoiceToGoogle(toolChoice: unknown): any {
  if (toolChoice === undefined || toolChoice === null) return undefined

  const name = extractToolChoiceName(toolChoice)
  if (name) {
    return {
      functionCallingConfig: {
        mode: "ANY",
        allowedFunctionNames: [name],
      },
    }
  }

  const mode =
    toolChoice === "auto"
      ? "AUTO"
      : toolChoice === "required" || toolChoice === "any"
      ? "ANY"
      : "NONE"

  return {
    functionCallingConfig: {
      mode,
    },
  }
}

/**
 * Resolve stop sequences stored either at the universal top level or in `provider_params.stop_sequences`.
 */
export function getUniversalStopSequences(universal: UniversalBody<any>): string[] | undefined {
  return normalizeStopSequences(
    universal.stop_sequences ?? universal.provider_params?.stop_sequences,
  )
}
