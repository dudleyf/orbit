// Disposable Codex stand-in for packaged acceptance. It will never start a turn.
import {createInterface} from 'node:readline'
import {existsSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
if (process.argv[2] === '--version') { console.log('codex-cli 0.130.0'); process.exit(0) }
if (!process.env.ORBIT_PLUGIN_ACCEPTANCE_ROOT || process.argv[2] !== 'app-server') process.exit(1)
const uuid = n => '12345678-0000-4000-8000-00000000000'+n
const project = {id:'P-ENG-1',uuid:uuid(3),name:'Integration demo',lead:null,members:[{id:uuid(2)}],
  description:'Read-only test brief',url:'https://linear.app/test/project/integration-demo-123456789abc',status:{name:'In Progress'},milestones:[]}
const issue = {id:'ENG-10',uuid:uuid(4),title:'Offline activity',archivedAt:null,project:project.name,
  projectId:project.uuid,parentId:null,url:'https://linear.app/test/issue/ENG-10',status:'In Progress',
  statusType:'started',description:'Check the reference',attachments:[],relations:{blockedBy:[]}}
const answers = {
  get_workspace:{id:uuid(1),url:'https://linear.app/test'}, get_user:{id:uuid(2),isActive:true},
  list_projects:{projects:[project],hasNextPage:false}, get_project:project,
  list_issues:{issues:[issue],hasNextPage:false}, get_issue:issue,list_comments:{comments:[],hasNextPage:false}
}
const tools = Object.fromEntries(Object.keys(answers).map(op => {
  const name='linear.'+op
  return [name,{name,_meta:{connector_id:'linear',link_id:'test'},annotations:{readOnlyHint:true,destructiveHint:false}}]
}))
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params} = JSON.parse(line)
  if (id === undefined) continue
  let result={}
  if (method==='config/read') result={config:{mcp_servers:{}}}
  if (method==='thread/start') result={thread:{id:'demo'}}
  if (method==='mcpServerStatus/list') result={data:[{name:'codex_apps',tools}]}
  if (method==='mcpServer/tool/call') {
    const answer=answers[params.tool.split('.')[1]]
    if (!answer) process.exit(2)
    const root = process.env.ORBIT_PLUGIN_ACCEPTANCE_ROOT
    if (params.tool==='linear.list_projects' && existsSync(join(root,'hold-read'))) {
      writeFileSync(join(root,'read-started'),'yes')
      for(let tick=0;tick<200 && !existsSync(join(root,'release-read'));tick++) {
        await new Promise(resolve=>setTimeout(resolve,50))
      }
    }
    if (params.tool==='linear.get_user' && existsSync(join(process.env.ORBIT_PLUGIN_ACCEPTANCE_ROOT,'switched'))) answer.id=uuid(8)
    result={structuredContent:answer}
  }
  if (method==='turn/start') process.exit(3)
  console.log(JSON.stringify({id,result}))
}
