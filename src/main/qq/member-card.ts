import type { ContextMessage } from './group-context';
export type CardRequest = { target?: string; targetHint?: string; error?: string };
const compact=(s:string)=>s.normalize('NFKC').replace(/\s+/g,'').toLowerCase();
export function resolveMemberHint(hint:string,members:unknown[]):{target?:string;name?:string;error?:string}{
 const wanted=compact(hint),matches=members.filter((m:any)=>/^\d{5,15}$/.test(String(m?.user_id))&&[m.card,m.nickname].some(n=>typeof n==='string'&&compact(n)===wanted)) as Array<{user_id:string|number;card?:string;nickname?:string}>;
 const unique=matches.filter((m,i,all)=>all.findIndex(x=>String(x.user_id)===String(m.user_id))===i);
 if(unique.length===1)return {target:String(unique[0].user_id),name:String(unique[0].card||unique[0].nickname||unique[0].user_id)};
 return {error:unique.length?'本群有多位成员使用这个名称，请真正@要查看的那一位。':'暂时没能按这个名字匹配本群成员，请真正@对方，我再查询他的记录。'};
}
export function memberCardRequest(message:ContextMessage,selfQQ:string,allowDirect=false):CardRequest|undefined {
 if(!message.atQQs.includes(selfQQ)&&!allowDirect)return;
 const text=message.text.trim().replace(/^(?:芙宁娜|芙寧娜|芙芙)[，,：:\s]*/,'').replace(/[。！!？?]+$/,'');
 if(!/人设|人設|角色卡|什么样的人|什麼樣的人|怎样的人|怎樣的人|怎么看|怎麼看|评价|評價|印象|认识|認識|了解|介绍|介紹|是谁|是誰|^\/(?:my-card|card)(?:\s|$)/.test(text)||/不要|别|別|不用|取消|停止/.test(text))return;
 const targets=[...new Set(message.atQQs.filter(qq=>qq!==selfQQ&&/^\d{5,15}$/.test(qq)))];
 if(message.atQQs.includes('all')||targets.length>1)return {error:'一次查看一位成员的角色卡，请真正@要查看的那位群友。'};
 if(targets.length===1)return {target:targets[0]};
 if(/你(?:的)?(?:人设|人設|角色卡)|你是什么样的人|你是什麼樣的人|^(?:介绍|介紹)(?:一下)?你自己$/.test(text))return;
 if(/^(?:你)?(?:还|還)?(?:认识|認識|了解)我(?:吗|嗎)?$/.test(text)||/我的|我是(?:什么|什麼|怎样|怎樣)|怎么看我|怎麼看我|评价我|評價我|对我的印象|對我的印象|^\/(?:my-card|card)(?:\s|$)/.test(text))return {target:message.userId};
 const patterns=[/^(?:你)?(?:还|還)?(?:认识|認識|了解)(.+?)(?:吗|嗎)?$/, /^(?:(?:请|請|帮我|幫我)[，,：:\s]*)?(?:评价|評價|介绍|介紹|了解|看看|查看|查询|查詢|总结|總結|分析)(?:一下)?(.+?)(?:的)?(?:人设|人設|角色卡|印象)$/, /^(?:评价|評價|介绍|介紹|你怎么看|你怎麼看)(?:一下)?(.+)$/, /^(.+?)(?:的(?:人设|人設|角色卡)|是什么样的人|是什麼樣的人|是怎样的人|是怎樣的人|是谁|是誰)$/];
 for(const re of patterns){const match=re.exec(text);if(!match)continue;const hint=match[1].trim().replace(/的$/,'');if(/^(?:我|自己)$/.test(hint))return {target:message.userId};if(/^(?:他|她|这位|這位|这个人|這個人|那个人|那個人)$/.test(hint))return {error:'请在消息里真正@要查看的成员，避免认错人。'};if(hint.length>=1&&hint.length<=60)return {targetHint:hint};}
 if(/他|她|这位|這位|这个人|這個人/.test(text))return {error:'请在消息里真正@要查看角色卡的群友，避免认错人。'};
 if(/我|^\/(?:my-card|card)(?:\s|$)/.test(text)||/^(?:请|請|帮我|幫我)?(?:查询|查詢|查看|查|看看|生成|总结|總結)?(?:一下)?(?:角色卡|人设|人設)$/.test(text))return {target:message.userId};
 return;
}
