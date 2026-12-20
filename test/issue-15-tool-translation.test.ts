import { describe, it, expect } from "vitest"
import { translateBetweenProviders } from "../src/models/translate.js"

const sampleTools = [
  {
    type: "function" as const,
    function: {
      name: "get_weather",
      description: "Get weather for a city",
      parameters: {
        type: "object",
        properties: { city: { type: "string" } },
        required: ["city"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_time",
      description: "Get local time for a city",
      parameters: {
        type: "object",
        properties: { city: { type: "string" } },
        required: ["city"],
      },
    },
  },
]

describe("Issue #15: translateBetweenProviders cross-provider tool results, tool_choice, and stop sequences", () => {
  describe("OpenAI -> Anthropic", () => {
    it("should coalesce consecutive OpenAI tool messages into a single user message with tool_result blocks", () => {
      const openaiBody = {
        model: "claude-sonnet-4-20250514",
        messages: [
          { role: "user", content: "Check weather and time in Tokyo" },
          {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "get_weather", arguments: '{"city":"Tokyo"}' },
              },
              {
                id: "call_2",
                type: "function",
                function: { name: "get_time", arguments: '{"city":"Tokyo"}' },
              },
            ],
          },
          {
            role: "tool",
            tool_call_id: "call_1",
            content: '{"temp":22}',
          },
          {
            role: "tool",
            tool_call_id: "call_2",
            content: "14:00 JST",
          },
        ],
        tools: sampleTools,
      }

      const result = translateBetweenProviders("openai", "anthropic", openaiBody as any) as any

      expect(result.messages).toHaveLength(3)
      expect(result.messages[0]).toEqual({
        role: "user",
        content: [{ type: "text", text: "Check weather and time in Tokyo" }],
      })

      expect(result.messages[1].role).toBe("assistant")
      expect(result.messages[1].content).toEqual([
        { type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Tokyo" } },
        { type: "tool_use", id: "call_2", name: "get_time", input: { city: "Tokyo" } },
      ])

      expect(result.messages[2].role).toBe("user")
      expect(result.messages[2].content).toEqual([
        { type: "tool_result", tool_use_id: "call_1", content: '{"temp":22}' },
        { type: "tool_result", tool_use_id: "call_2", content: "14:00 JST" },
      ])
    })

    it("should map OpenAI tool_choice modes and named function to Anthropic format", () => {
      const base = {
        model: "claude-sonnet-4-20250514",
        messages: [{ role: "user", content: "Hello" }],
        tools: sampleTools,
      }

      expect(
        (translateBetweenProviders("openai", "anthropic", { ...base, tool_choice: "auto" } as any) as any)
          .tool_choice,
      ).toEqual({ type: "auto" })

      expect(
        (translateBetweenProviders("openai", "anthropic", { ...base, tool_choice: "required" } as any) as any)
          .tool_choice,
      ).toEqual({ type: "any" })

      expect(
        (translateBetweenProviders("openai", "anthropic", { ...base, tool_choice: "none" } as any) as any)
          .tool_choice,
      ).toEqual({ type: "none" })

      expect(
        (
          translateBetweenProviders("openai", "anthropic", {
            ...base,
            tool_choice: { type: "function", function: { name: "get_weather" } },
          } as any) as any
        ).tool_choice,
      ).toEqual({ type: "tool", name: "get_weather" })
    })

    it("should translate OpenAI stop string and array to Anthropic stop_sequences", () => {
      const single = translateBetweenProviders("openai", "anthropic", {
        model: "claude-sonnet-4-20250514",
        messages: [{ role: "user", content: "Hello" }],
        stop: "STOP",
      } as any) as any
      expect(single.stop_sequences).toEqual(["STOP"])

      const multi = translateBetweenProviders("openai", "anthropic", {
        model: "claude-sonnet-4-20250514",
        messages: [{ role: "user", content: "Hello" }],
        stop: ["END", "\n\nHuman:"],
      } as any) as any
      expect(multi.stop_sequences).toEqual(["END", "\n\nHuman:"])
    })
  })

  describe("OpenAI -> Google", () => {
    it("should resolve tool_call_id to functionResponse.name, use user role, and coalesce consecutive tool turns", () => {
      const openaiBody = {
        model: "gemini-2.5-flash",
        messages: [
          { role: "user", content: "Check weather and time in Tokyo" },
          {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "get_weather", arguments: '{"city":"Tokyo"}' },
              },
              {
                id: "call_2",
                type: "function",
                function: { name: "get_time", arguments: '{"city":"Tokyo"}' },
              },
            ],
          },
          {
            role: "tool",
            tool_call_id: "call_1",
            content: '{"temp":22}',
          },
          {
            role: "tool",
            tool_call_id: "call_2",
            content: "14:00 JST",
          },
        ],
        tools: sampleTools,
      }

      const result = translateBetweenProviders("openai", "google", openaiBody as any) as any

      expect(result.contents).toHaveLength(3)
      expect(result.contents[0].role).toBe("user")
      expect(result.contents[1].role).toBe("model")
      expect(result.contents[1].parts).toEqual([
        { functionCall: { id: "call_1", name: "get_weather", args: { city: "Tokyo" } } },
        { functionCall: { id: "call_2", name: "get_time", args: { city: "Tokyo" } } },
      ])

      expect(result.contents[2].role).toBe("user")
      expect(result.contents[2].parts).toEqual([
        { functionResponse: { id: "call_1", name: "get_weather", response: { output: '{"temp":22}' } } },
        { functionResponse: { id: "call_2", name: "get_time", response: { output: "14:00 JST" } } },
      ])
    })

    it("should map OpenAI tool_choice modes and named function to Google toolConfig", () => {
      const base = {
        model: "gemini-2.5-flash",
        messages: [{ role: "user", content: "Hello" }],
        tools: sampleTools,
      }

      expect(
        (translateBetweenProviders("openai", "google", { ...base, tool_choice: "auto" } as any) as any)
          .toolConfig?.functionCallingConfig,
      ).toEqual({ mode: "AUTO" })

      expect(
        (translateBetweenProviders("openai", "google", { ...base, tool_choice: "required" } as any) as any)
          .toolConfig?.functionCallingConfig,
      ).toEqual({ mode: "ANY" })

      expect(
        (translateBetweenProviders("openai", "google", { ...base, tool_choice: "none" } as any) as any)
          .toolConfig?.functionCallingConfig,
      ).toEqual({ mode: "NONE" })

      expect(
        (
          translateBetweenProviders("openai", "google", {
            ...base,
            tool_choice: { type: "function", function: { name: "get_weather" } },
          } as any) as any
        ).toolConfig?.functionCallingConfig,
      ).toEqual({ mode: "ANY", allowedFunctionNames: ["get_weather"] })
    })

    it("should translate OpenAI stop string and array to Google generationConfig.stopSequences", () => {
      const single = translateBetweenProviders("openai", "google", {
        model: "gemini-2.5-flash",
        messages: [{ role: "user", content: "Hello" }],
        stop: "STOP",
      } as any) as any
      expect(single.generationConfig?.stopSequences).toEqual(["STOP"])

      const multi = translateBetweenProviders("openai", "google", {
        model: "gemini-2.5-flash",
        messages: [{ role: "user", content: "Hello" }],
        stop: ["END", "STOP"],
      } as any) as any
      expect(multi.generationConfig?.stopSequences).toEqual(["END", "STOP"])
    })
  })

  describe("Anthropic -> OpenAI", () => {
    it("should emit content: null on tool-only assistant turns and split user tool_result blocks into role: tool messages", () => {
      const anthropicBody = {
        model: "gpt-4o",
        max_tokens: 1024,
        messages: [
          { role: "user", content: "Check weather and time in Tokyo" },
          {
            role: "assistant",
            content: [
              { type: "tool_use", id: "toolu_1", name: "get_weather", input: { city: "Tokyo" } },
              { type: "tool_use", id: "toolu_2", name: "get_time", input: { city: "Tokyo" } },
            ],
          },
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "toolu_1", content: '{"temp":22}' },
              { type: "tool_result", tool_use_id: "toolu_2", content: [{ type: "text", text: "14:00 JST" }] },
            ],
          },
        ],
        tools: [
          {
            name: "get_weather",
            description: "Get weather",
            input_schema: { type: "object", properties: { city: { type: "string" } } },
          },
          {
            name: "get_time",
            description: "Get time",
            input_schema: { type: "object", properties: { city: { type: "string" } } },
          },
        ],
      }

      const result = translateBetweenProviders("anthropic", "openai", anthropicBody as any) as any

      expect(result.messages).toHaveLength(4)
      expect(result.messages[0]).toEqual({ role: "user", content: "Check weather and time in Tokyo" })

      expect(result.messages[1]).toEqual({
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "toolu_1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Tokyo"}' },
          },
          {
            id: "toolu_2",
            type: "function",
            function: { name: "get_time", arguments: '{"city":"Tokyo"}' },
          },
        ],
      })

      expect(result.messages[2]).toEqual({
        role: "tool",
        tool_call_id: "toolu_1",
        content: '{"temp":22}',
      })
      expect(result.messages[3]).toEqual({
        role: "tool",
        tool_call_id: "toolu_2",
        content: "14:00 JST",
      })
    })

    it("should preserve trailing user text alongside tool_result blocks when translating Anthropic -> OpenAI", () => {
      const anthropicBody = {
        model: "gpt-4o",
        max_tokens: 1024,
        messages: [
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_1", name: "get_weather", input: { city: "NYC" } }],
          },
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "toolu_1", content: "Sunny" },
              { type: "text", text: "Now summarize." },
            ],
          },
        ],
      }

      const result = translateBetweenProviders("anthropic", "openai", anthropicBody as any) as any

      expect(result.messages).toEqual([
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "toolu_1",
              type: "function",
              function: { name: "get_weather", arguments: '{"city":"NYC"}' },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: "toolu_1",
          content: "Sunny",
        },
        {
          role: "user",
          content: "Now summarize.",
        },
      ])
    })

    it("should map Anthropic tool_choice variants and stop_sequences to OpenAI format", () => {
      const base = {
        model: "gpt-4o",
        max_tokens: 1024,
        messages: [{ role: "user", content: "Hello" }],
        tools: [
          {
            name: "get_weather",
            description: "Get weather",
            input_schema: { type: "object", properties: {} },
          },
        ],
      }

      expect(
        (translateBetweenProviders("anthropic", "openai", { ...base, tool_choice: { type: "auto" } } as any) as any)
          .tool_choice,
      ).toBe("auto")

      expect(
        (translateBetweenProviders("anthropic", "openai", { ...base, tool_choice: { type: "any" } } as any) as any)
          .tool_choice,
      ).toBe("required")

      expect(
        (translateBetweenProviders("anthropic", "openai", { ...base, tool_choice: { type: "none" } } as any) as any)
          .tool_choice,
      ).toBe("none")

      expect(
        (
          translateBetweenProviders("anthropic", "openai", {
            ...base,
            tool_choice: { type: "tool", name: "get_weather" },
          } as any) as any
        ).tool_choice,
      ).toEqual({ type: "function", function: { name: "get_weather" } })

      expect(
        (
          translateBetweenProviders("anthropic", "openai", {
            ...base,
            stop_sequences: ["END", "STOP"],
          } as any) as any
        ).stop,
      ).toEqual(["END", "STOP"])
    })
  })

  describe("Google <-> Anthropic / OpenAI tool_choice and stopSequences", () => {
    it("should translate Google allowedFunctionNames and stopSequences to OpenAI and Anthropic", () => {
      const googleBody = {
        contents: [{ role: "user", parts: [{ text: "Check weather" }] }],
        tools: [
          {
            functionDeclarations: [
              {
                name: "get_weather",
                description: "Get weather",
                parameters: { type: "object", properties: { city: { type: "string" } } },
              },
            ],
          },
        ],
        toolConfig: {
          functionCallingConfig: {
            mode: "ANY",
            allowedFunctionNames: ["get_weather"],
          },
        },
        generationConfig: {
          stopSequences: ["END", "HALT"],
        },
      }

      const toOpenAI = translateBetweenProviders("google", "openai", googleBody as any) as any
      expect(toOpenAI.tool_choice).toEqual({ type: "function", function: { name: "get_weather" } })
      expect(toOpenAI.stop).toEqual(["END", "HALT"])

      const toAnthropic = translateBetweenProviders("google", "anthropic", googleBody as any) as any
      expect(toAnthropic.tool_choice).toEqual({ type: "tool", name: "get_weather" })
      expect(toAnthropic.stop_sequences).toEqual(["END", "HALT"])
    })

    it("should translate Google mode ANY (without allowedFunctionNames) to OpenAI required and Anthropic any", () => {
      const googleBody = {
        contents: [{ role: "user", parts: [{ text: "Check weather" }] }],
        toolConfig: {
          functionCallingConfig: { mode: "ANY" },
        },
      }

      expect((translateBetweenProviders("google", "openai", googleBody as any) as any).tool_choice).toBe("required")
      expect((translateBetweenProviders("google", "anthropic", googleBody as any) as any).tool_choice).toEqual({
        type: "any",
      })
    })

    it("should translate Anthropic specific tool_choice and stop_sequences to Google", () => {
      const anthropicBody = {
        model: "gemini-2.5-flash",
        max_tokens: 1024,
        messages: [{ role: "user", content: "Hello" }],
        tool_choice: { type: "tool", name: "get_weather" },
        stop_sequences: ["DONE"],
      }

      const toGoogle = translateBetweenProviders("anthropic", "google", anthropicBody as any) as any
      expect(toGoogle.toolConfig?.functionCallingConfig).toEqual({
        mode: "ANY",
        allowedFunctionNames: ["get_weather"],
      })
      expect(toGoogle.generationConfig?.stopSequences).toEqual(["DONE"])
    })
  })
})
