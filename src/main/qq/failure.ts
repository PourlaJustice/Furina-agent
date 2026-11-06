export type QQFailure = { code: string; httpStatus?: number; userMessage: string };

// Only fixed classifications leave this function. Provider errors may contain credentials or group text.
export function classifyQQFailure(error: unknown): QQFailure {
  const value = error && typeof error === 'object' ? error as { status?: unknown; name?: unknown; message?: unknown; cause?: unknown } : {};
  const status = typeof value.status === 'number' && Number.isInteger(value.status) && value.status >= 100 && value.status <= 599 ? value.status : undefined;
  const name = typeof value.name === 'string' ? value.name : '';
  const message = typeof value.message === 'string' ? value.message : '';
  const failure = (code: string, userMessage: string): QQFailure => ({ code, httpStatus: status, userMessage });
  if (status === 400 && /(?:supported.*model|model.*(?:not found|not exist|unsupported|invalid)|invalid.*model)/i.test(message)) {
    return failure('model_invalid', '当前配置的模型名称不可用，请让主人检查桌宠的模型设置。');
  }
  if (status === 401 || status === 403 || message === 'QQ_MODEL_KEY_MISSING') return failure('model_auth', '模型服务的密钥或权限有问题，请让主人检查模型设置。');
  if (status === 402 || /insufficient.*(?:balance|quota)|balance.*insufficient/i.test(message)) return failure('model_balance', '模型服务余额或额度不足，请让主人检查账户。');
  if (status === 429) return failure('model_rate_limit', '模型服务暂时限流了，请稍后再叫我。');
  if (/timeout|timed out/i.test(name + ' ' + message)) return failure('timeout', '这次等待回答超时了，请稍后再叫我。');
  if (status !== undefined && status >= 500) return failure('service_unavailable', '模型服务暂时异常，请稍后再叫我。');
  if (/connection error|fetch failed|ECONN|ENOTFOUND/i.test(message)) return failure('connection', '暂时连不上模型服务，请稍后再叫我。');
  if (name === 'ZodError' || name === 'OutputParserException' || /QQ_EMPTY_ANSWER|QQ_TOOL_RESULT_NOT_EXPLAINED|QQ_REPLY_EMPTY/.test(message)) {
    return failure('answer_invalid', '这次回答没有生成完整，请换个说法再叫我。');
  }
  if (status === 400) return failure('model_request_invalid', '模型服务没有接受这次请求，请让主人查看 QQ Agent 错误日志。');
  return failure('generation_failed', '这次没能完成回答，请稍后再叫我。');
}
