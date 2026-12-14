import { imageReply } from './image-generation';
import { researchReply } from './research-reply';
import { singingReply } from './singing';
import { inferDiningRequest, parseDiningRequest, requesterLocation, DINING_EXTRACTION_PROMPT } from './dining-location';
import type { ContextMessage } from './group-context';
import type { V2Config } from './config';
import type { ReplyPlan } from './media';
import type { buildQQV2Tools, QQInvocation } from './tool-bridge';
import { restaurantChoices, renderRestaurantResult } from './public-search';

type Turn = {
  context: QQInvocation;
  source: ContextMessage;
  dining: boolean;
  getTools: () => ReturnType<typeof buildQQV2Tools>;
  analyze: (tokens: number, instruction: string, input: string) => Promise<string>;
};

type Feature = {
  access: 'chat' | 'agent' | 'direct-agent';
  handle(turn: Turn): ReplyPlan | undefined | Promise<ReplyPlan | undefined>;
};

export function diningReply(result?: Record<string, unknown>): ReplyPlan {
  return {
    action: 'reply', voice: false,
    text: renderRestaurantResult(result),
    diningRecommendations: restaurantChoices(result),
  };
}

async function diningFeature({ context, source, dining, getTools, analyze }: Turn): Promise<ReplyPlan | undefined> {
  if (!dining) return;
  const { tools, network } = await getTools();
  const restaurant = tools.find(tool => tool.name === 'restaurant_search');
  if (!restaurant) return;
  let request = inferDiningRequest(source.text, !!context.diningFollowup, context.diningFollowup);
  const shared = requesterLocation(context.messages, context.groupId, context.requesterQQ, context.sourceMessageId);
  if (!request.city && !request.area && !shared && source.text.trim()) {
    try {
      const extracted = await analyze(300, DINING_EXTRACTION_PROMPT, source.text);
      const parsed = parseDiningRequest(source.text, extracted);
      request = {
        ...parsed,
        cuisine: parsed.cuisine !== '美食' ? parsed.cuisine : request.cuisine,
        budgetPerPerson: parsed.budgetPerPerson ?? request.budgetPerPerson,
      };
    } catch {
      context.signal.throwIfAborted();
      // The original request is still valid if a provider rewrites a place or returns invalid JSON.
    }
  }
  await restaurant.invoke(request);
  context.signal.throwIfAborted();
  const result = network().restaurants.at(-1);
  return {
    ...diningReply(result),
    diningFollowup: result?.needsLocation === true ? { cuisine: request.cuisine, budgetPerPerson: request.budgetPerPerson } : null,
  };
}

// Order is precedence. Returning undefined allows the next feature or normal chat to handle the turn.
const features: Feature[] = [
  { access: 'direct-agent', handle: async ({ source, context }) => {
    const image = await imageReply(source.text, context.groupId, context.requesterQQ, context.signal);
    if (image) return { action: 'reply', voice: false, ...image };
  } },
  { access: 'chat', handle: ({ source, context }) => {
    const singing = singingReply(source, context.messages);
    if (singing) return { action: 'reply', voice: false, singingHandled: true, ...singing };
  } },
  { access: 'agent', handle: diningFeature },
  { access: 'agent', handle: ({ source, context, analyze }) =>
    researchReply(source, context.messages, context.signal, analyze) },
];

export async function featureReply(turn: Turn, mode: V2Config['mode']): Promise<ReplyPlan | undefined> {
  if (mode === 'echo' || turn.context.chatTarget) return;
  for (const feature of features) {
    if (feature.access !== 'chat' && mode !== 'agent') continue;
    if (feature.access === 'direct-agent' && turn.context.trigger === 'proactive') continue;
    turn.context.signal.throwIfAborted();
    const result = await feature.handle(turn);
    if (result) return result;
  }
}
