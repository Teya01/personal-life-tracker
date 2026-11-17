// Check rendered text/color pairs, rather than a duplicate list of theme tokens.
export function textContrastProblems(){
 const color=(s:string)=>{const n=s.match(/[\d.]+/g)?.map(Number)||[];return [n[0]||0,n[1]||0,n[2]||0,n[3]??1];};
 const luminance=(rgb:number[])=>rgb.slice(0,3).map(n=>{const c=n/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;}).reduce((v,c,i)=>v+c*[.2126,.7152,.0722][i],0);
 const issues:string[]=[],walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let node:Node|null;
 while((node=walker.nextNode())){
  const el=node.parentElement;if(!el||!node.textContent?.trim()||el.closest('script,style,option,[aria-hidden=true],:disabled,[disabled]'))continue;
  const range=document.createRange();range.selectNode(node);if(!range.getBoundingClientRect().width||!range.getBoundingClientRect().height)continue;
  const style=getComputedStyle(el);if(style.visibility==='hidden')continue;
  let bg=[255,255,255,1],ancestor:Element|null=el;const layers:number[][]=[];
  while(ancestor){layers.unshift(color(getComputedStyle(ancestor).backgroundColor));ancestor=ancestor.parentElement;}
  for(const c of layers)bg=c.slice(0,3).map((v,i)=>v*c[3]+bg[i]*(1-c[3]));
  const foreground=color(style.color),fg=foreground.slice(0,3).map((v,i)=>v*foreground[3]+bg[i]*(1-foreground[3])),a=luminance(fg),b=luminance(bg),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05),large=parseFloat(style.fontSize)>=24||parseFloat(style.fontSize)>=18.667&&Number(style.fontWeight)>=700;
  if(ratio<(large?3:4.5))issues.push(node.textContent.trim().slice(0,65)+' — '+ratio.toFixed(2)+':1');
 }
 return [...new Set(issues)];
}
