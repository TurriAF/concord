import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import * as vscode from 'vscode'
import { JSON_INSTRUCTIONS, REVIEW_SYSTEM, ReviewSchema, parseLooseJson, type Review } from '../core/review.js'

export const SECRET_KEY = 'concord.anthropicApiKey'

export class NoProviderError extends Error {}
export class ConsentError extends Error {}

export interface ReviewResult {
  review: Review
  provider: string
}

async function viaCopilot(prompt: string, token: vscode.CancellationToken): Promise<ReviewResult | undefined> {
  if (!vscode.lm?.selectChatModels) return undefined
  const models = await vscode.lm.selectChatModels({ vendor: 'copilot' })
  // Prefer a strong general model when several are available.
  const model = models.find((m) => /claude|sonnet|opus/i.test(m.family)) ?? models.find((m) => /gpt-5|gpt-4\.1|gpt-4o/i.test(m.family)) ?? models[0]
  if (!model) return undefined
  const messages = [vscode.LanguageModelChatMessage.User(`${REVIEW_SYSTEM}\n\n${JSON_INSTRUCTIONS}\n\n${prompt}`)]
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await model.sendRequest(messages, { justification: 'Concord reviews your agent instruction files.' }, token)
      let text = ''
      for await (const chunk of response.text) text += chunk
      try {
        return { review: parseLooseJson(text), provider: `Copilot · ${model.name}` }
      } catch {
        messages.push(vscode.LanguageModelChatMessage.Assistant(text), vscode.LanguageModelChatMessage.User('That was not valid JSON for the requested type. Reply again with ONLY the JSON object.'))
      }
    }
    throw new Error('invalid-json')
  } catch (err) {
    if (err instanceof vscode.LanguageModelError && err.code === vscode.LanguageModelError.NoPermissions().code) throw new ConsentError()
    throw err
  }
}

async function viaAnthropic(prompt: string, apiKey: string, model: string, token: vscode.CancellationToken): Promise<ReviewResult> {
  const client = new Anthropic({ apiKey })
  const controller = new AbortController()
  const sub = token.onCancellationRequested(() => controller.abort())
  try {
    const response = await client.messages.parse(
      {
        model,
        max_tokens: 8000,
        system: REVIEW_SYSTEM,
        output_config: { effort: 'medium', format: zodOutputFormat(ReviewSchema) },
        messages: [{ role: 'user', content: prompt }],
      },
      { signal: controller.signal },
    )
    if (response.stop_reason === 'refusal') throw new Error('refusal')
    if (response.stop_reason === 'max_tokens') throw new Error('max_tokens')
    if (!response.parsed_output) throw new Error('invalid-json')
    return { review: response.parsed_output, provider: `Anthropic · ${model}` }
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new Error('invalid API key (401)')
    if (err instanceof Anthropic.RateLimitError) throw new Error('rate limited (429), try again later')
    if (err instanceof Anthropic.APIError) throw new Error(`${err.status ?? ''} ${err.message}`.trim())
    throw err
  } finally {
    sub.dispose()
  }
}

/** Runs the review with the configured provider. "auto" uses the Anthropic key if one is saved, otherwise Copilot. */
export async function runReview(context: vscode.ExtensionContext, prompt: string, token: vscode.CancellationToken): Promise<ReviewResult> {
  const config = vscode.workspace.getConfiguration('concord')
  const provider = config.get<'auto' | 'copilot' | 'anthropic'>('ai.provider', 'auto')
  const model = config.get<string>('ai.model', 'claude-opus-5-5')
  const apiKey = await context.secrets.get(SECRET_KEY)

  if (provider === 'anthropic' || (provider === 'auto' && apiKey)) {
    if (!apiKey) throw new NoProviderError()
    return viaAnthropic(prompt, apiKey, model, token)
  }
  const copilot = await viaCopilot(prompt, token)
  if (copilot) return copilot
  throw new NoProviderError()
}
