export function validKey(value) {
  return typeof value==='string'&&/^[\x21-\x7e]+$/.test(value);
}

export function signInRequired(response) {
  return response.type==='opaqueredirect'||(response.status>=300&&response.status<400);
}

export async function connectionFailure(fetcher=fetch) {
  const prompt='请刷新论文精读 Agent 后重新测试。';
  try{
    const health=await fetcher('/api/config',{
      method:'GET',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(5000)
    });
    if(signInRequired(health)||[401,403].includes(health.status))return '网站会话已失效或没有访问权限。请重新打开论文精读 Agent 并登录。';
    const state=health.ok?await health.json().catch(()=>null):null;
    if(typeof state?.configured==='boolean')return '网站可访问，但模型请求未收到响应。'+prompt;
    if(!health.ok)return '网站暂时无法响应（HTTP '+health.status+'）。'+prompt;
    return '网站返回了登录页或其他非预期内容。请重新打开论文精读 Agent 并登录。';
  }catch{
    return '浏览器未能连到论文精读网站。请重新打开页面后再测试。';
  }
}
