export interface SpatialLabel {id:string;x:number;y:number;width:number;height:number;priority:number}
/** 只处理实际显示的少量标签；相机不动时不运行，不改变三维节点位置。 */
export function placeSpatialLabels(labels:SpatialLabel[],width:number,height:number) {
  const placed:SpatialLabel[]=[],result=new Map<string,{x:number;y:number}>()
  const bound=(label:SpatialLabel,x:number,y:number)=>({...label,x:Math.max(label.width/2+5,Math.min(width-label.width/2-5,x)),y:Math.max(5,Math.min(height-label.height-5,y))})
  const overlap=(a:SpatialLabel,b:SpatialLabel)=>Math.max(0,Math.min(a.x+a.width/2+3,b.x+b.width/2+3)-Math.max(a.x-a.width/2-3,b.x-b.width/2-3))*Math.max(0,Math.min(a.y+a.height+3,b.y+b.height+3)-Math.max(a.y-3,b.y-3))
  for(const label of [...labels].sort((a,b)=>a.priority-b.priority||a.id.localeCompare(b.id))) {
    let best=bound(label,label.x,label.y),score=Infinity
    for(let i=0;i<27;i++) {
      const ring=Math.ceil(i/2),direction=i%2?-1:1
      const candidate=bound(label,label.x+(ring>6?(direction*(label.width+12)):0),label.y+direction*(ring%7)*(label.height+6))
      const cost=placed.reduce((n,p)=>n+overlap(candidate,p)*100,0)+Math.abs(candidate.y-label.y)+Math.abs(candidate.x-label.x)*.5
      if(cost<score){score=cost;best=candidate}
      if(cost===0)break
    }
    placed.push(best);result.set(label.id,{x:best.x,y:best.y})
  }
  return result
}
