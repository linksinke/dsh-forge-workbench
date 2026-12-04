import { useEffect, useRef, type RefObject } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { NeuralEdge, NeuralNode } from './neural-graph'
import { activityLabel, categories } from './neural-graph'
import { nodeRadius, seedOf, topologyKey } from './neural-layout'
import { spatialCameraDistance, spatialLayout, type Point3 } from './neural-spatial'
import { isNodeClick, nodeGesture, type NodeGesture } from './neural-gesture'
import { neuralAppearance } from './neural-appearance'
import { placeSpatialLabels, type SpatialLabel } from './neural-labels'
import { stepWater, stillWater, waterGlow } from './neural-water'
import { buildMeteorEvent, buildStarField, celestialSeed, nextMeteor, selectSpaceQuality, workingPulse, type CelestialStar, type MeteorEvent, type MeteorKind, type SpaceQualityProfile } from './neural-celestial'

export interface Neural3DApi { reset: () => void; zoomBy: (factor: number) => void }
export interface SpatialAnchor { x: number; y: number; visible: boolean; radius: number; width: number; height: number }
interface Props {
  nodes: NeuralNode[]; edges: NeuralEdge[]; selected: string; hovered: string; runtimeLive: boolean
  apiRef: RefObject<Neural3DApi | null>
  onSelect: (id: string) => void; onOpen: (node: NeuralNode) => void; onHover: (id: string) => void
  onAnchor: (point: SpatialAnchor) => void; onZoom: (zoom: number) => void; onUnavailable: (message: string) => void
}

/** WebGL 实体、透视相机、轨道旋转与射线拾取；DOM 标签保持可访问交互。 */
export function NeuralSpace3D(props: Props) {
  const host = useRef<HTMLDivElement>(null)
  const current = useRef(props); current.current = props
  const labels = useRef(new Map<string, HTMLButtonElement>())
  const refresh = useRef(() => {})
  useEffect(() => { refresh.current() }, [props.nodes, props.edges, props.selected, props.hovered, props.runtimeLive, props.onAnchor])

  useEffect(() => {
    const element = host.current
    if (!element) return
    let renderer: THREE.WebGLRenderer
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' }) }
    catch { current.current.onUnavailable('当前图形环境未提供 WebGL 2，已切到二维备用视图'); return }
    const canvas = renderer.domElement
    canvas.setAttribute('aria-label', '立体神经网络，拖动旋转，右键或Shift拖动平移，滚轮缩放')
    canvas.tabIndex = 0
    element.prepend(canvas)
    element.dataset.renderer = 'webgl2'
    renderer.setPixelRatio(1.25)
    renderer.setClearColor(0x000000, 0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    const scene = new THREE.Scene()
    // A display-only transform: geometry and projected labels share the same water motion.
    const network = new THREE.Group(); scene.add(network)
    const waterGeometry = new THREE.PlaneGeometry(2, 2)
    const waterMaterial = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uLight: { value: 0 }, uPointer: { value: new THREE.Vector2() } },
      transparent: true, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,.999,1.0);}',
      fragmentShader: `varying vec2 vUv;uniform float uTime;uniform float uLight;uniform vec2 uPointer;
        void main(){
          vec2 p=vUv*2.0-1.0;float t=uTime*.055;p+=uPointer*.045;
          float fold=sin(p.x*2.7+p.y*1.3+t)+sin(p.y*3.2-p.x*.9-t*.72);
          float cloud=.5+.5*sin(p.x*3.1+fold*.8+t*.43);
          float veil=cloud*(.5+.5*sin(p.y*2.8+fold*.55-t*.6));
          float shaft=pow(.5+.5*sin(p.x*4.2+p.y*1.5+fold*.3+t*.35),4.0);
          vec3 tint=mix(vec3(.19,.43,.44),vec3(.72,.90,.84),uLight);
          gl_FragColor=vec4(tint,(.07+veil*.18+shaft*.045)*mix(1.0,.72,uLight));
        }`,
    })
    const waterVeil = new THREE.Mesh(waterGeometry, waterMaterial)
    waterVeil.frustumCulled = false; waterVeil.renderOrder = -8; scene.add(waterVeil)
    const camera = new THREE.PerspectiveCamera(46, 1, .1, 20000)
    const controls = new OrbitControls(camera, canvas)
    controls.enableDamping = true; controls.dampingFactor = .12
    controls.screenSpacePanning = true; controls.zoomToCursor = true
    controls.minPolarAngle = .12; controls.maxPolarAngle = Math.PI - .12
    const ambient = new THREE.AmbientLight(0xc9daff, .8)
    const key = new THREE.DirectionalLight(0xe9f4ff, .8); key.position.set(140, 300, 280)
    scene.add(ambient, key)
    const lowSphere = new THREE.SphereGeometry(1, 12, 8)
    const highSphere = new THREE.SphereGeometry(1, 24, 16)
    const darkMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff })
    const litMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x27535d, emissiveIntensity: .35 })
    const meshPools = {
      darkLow: new THREE.InstancedMesh(lowSphere, darkMaterial, 160),
      darkHigh: new THREE.InstancedMesh(highSphere, darkMaterial, 160),
      litLow: new THREE.InstancedMesh(lowSphere, litMaterial, 160),
      litHigh: new THREE.InstancedMesh(highSphere, litMaterial, 160),
    }
    type MeshPoolKey = keyof typeof meshPools
    for (const mesh of Object.values(meshPools)) { mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); mesh.frustumCulled = false; network.add(mesh) }
    const starGeometry = new THREE.BufferGeometry()
    const starMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uPixelRatio: { value: 1 }, uReduced: { value: 0 }, uLight: { value: 0 },
      },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'attribute float aSize;attribute float aAlpha;attribute float aPhase;attribute float aTwinkle;attribute float aLayer;varying vec3 vColor;varying float vAlpha;varying float vPhase;varying float vTwinkle;varying float vLayer;uniform float uPixelRatio;void main(){vec4 p=modelViewMatrix*vec4(position,1.0);gl_Position=projectionMatrix*p;gl_PointSize=clamp(aSize*uPixelRatio*(900.0/max(450.0,-p.z)),.65*uPixelRatio,5.2*uPixelRatio);vColor=color;vAlpha=aAlpha;vPhase=aPhase;vTwinkle=aTwinkle;vLayer=aLayer;}',
      fragmentShader: 'varying vec3 vColor;varying float vAlpha;varying float vPhase;varying float vTwinkle;varying float vLayer;uniform float uTime;uniform float uReduced;uniform float uLight;void main(){float r=length(gl_PointCoord-vec2(.5))*2.0;if(r>1.0)discard;float soft=1.0-smoothstep(.18,1.0,r);float shimmer=uReduced>.5?1.0:1.0-vTwinkle*(.5+.5*sin(uTime*.72+vPhase));float theme=uLight>.5?mix(.22,.58,vLayer*.5):1.0;gl_FragColor=vec4(vColor,soft*vAlpha*shimmer*theme);}',
      vertexColors: true,
    })
    const stars = new THREE.Points(starGeometry, starMaterial); stars.frustumCulled = false; stars.renderOrder = -10; scene.add(stars)
    const lineGeometry = new THREE.BufferGeometry(), lineMaterial = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: .62 })
    const lines = new THREE.LineSegments(lineGeometry, lineMaterial); lines.frustumCulled = false; network.add(lines)
    const arrowGeometry = new THREE.ConeGeometry(1.3, 4, 5)
    const arrowMaterial = new THREE.MeshBasicMaterial({ color: 0x6d7f98 })
    const arrows = new THREE.InstancedMesh(arrowGeometry, arrowMaterial, 160); arrows.frustumCulled = false; network.add(arrows)
    const haloGeometry = new THREE.BufferGeometry()
    const haloPositions = new Float32Array(160 * 3), haloColors = new Float32Array(160 * 3), haloRadii = new Float32Array(160), haloPulse = new Float32Array(160 * 2)
    haloGeometry.setAttribute('position', new THREE.BufferAttribute(haloPositions, 3).setUsage(THREE.DynamicDrawUsage))
    haloGeometry.setAttribute('aColor', new THREE.BufferAttribute(haloColors, 3).setUsage(THREE.DynamicDrawUsage))
    haloGeometry.setAttribute('aRadius', new THREE.BufferAttribute(haloRadii, 1).setUsage(THREE.DynamicDrawUsage))
    haloGeometry.setAttribute('aPulse', new THREE.BufferAttribute(haloPulse, 2).setUsage(THREE.DynamicDrawUsage))
    const haloStrengths = new Float32Array(160), haloWork = new Float32Array(160)
    haloGeometry.setAttribute('aStrength', new THREE.BufferAttribute(haloStrengths, 1).setUsage(THREE.DynamicDrawUsage))
    haloGeometry.setAttribute('aWorking', new THREE.BufferAttribute(haloWork, 1).setUsage(THREE.DynamicDrawUsage))
    const maxPointSize = Math.min(384, renderer.getContext().getParameter(renderer.getContext().ALIASED_POINT_SIZE_RANGE)[1])
    const haloMaterial = new THREE.ShaderMaterial({
      uniforms: { uFocal: { value: 500 }, uStrength: { value: .28 }, uTime: { value: 0 }, uReduced: { value: 0 }, uMaxSize: { value: maxPointSize } }, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false,
      vertexShader: 'attribute vec3 aColor;attribute float aRadius;attribute vec2 aPulse;attribute float aStrength;attribute float aWorking;varying vec3 vColor;varying float vPulse;uniform float uFocal;uniform float uTime;uniform float uReduced;uniform float uMaxSize;void main(){float wave=uReduced>.5?.6:.5+.5*sin(uTime*aPulse.y+aPulse.x);float radius=aRadius*(1.0+aWorking*wave*.12);vec4 p=modelViewMatrix*vec4(position,1.0);gl_Position=projectionMatrix*p;gl_PointSize=clamp(2.0*radius*uFocal/max(1.0,-p.z),2.0,uMaxSize);vColor=aColor;vPulse=aStrength*mix(1.0,.76+wave*.24,aWorking);}',
      fragmentShader: 'varying vec3 vColor;varying float vPulse;uniform float uStrength;void main(){float r=length(gl_PointCoord-vec2(.5))*2.0;if(r>1.0)discard;float scatter=exp(-r*r*4.2)*(1.0-smoothstep(.65,1.0,r));float core=exp(-r*r*26.0);float a=(scatter*.56+core*.24)*uStrength*vPulse;gl_FragColor=vec4(vColor,a);}',
    })
    const halo = new THREE.Points(haloGeometry, haloMaterial); halo.frustumCulled = false; halo.renderOrder = 2; network.add(halo)
    const particleGeometry = new THREE.BufferGeometry(), particlePositions = new Float32Array(32 * 3)
    particleGeometry.setAttribute('position', new THREE.BufferAttribute(particlePositions, 3).setUsage(THREE.DynamicDrawUsage))
    const particleMaterial = new THREE.PointsMaterial({ size: 2.3, color: 0xb7f1ff, transparent: true, opacity: .9, depthWrite: false })
    const particles = new THREE.Points(particleGeometry, particleMaterial); particles.frustumCulled = false; network.add(particles)
    const meteorGeometry = new THREE.BufferGeometry(), meteorPositions = new Float32Array(12 * 2 * 3), meteorColors = new Float32Array(12 * 2 * 3)
    meteorGeometry.setAttribute('position', new THREE.BufferAttribute(meteorPositions, 3).setUsage(THREE.DynamicDrawUsage))
    meteorGeometry.setAttribute('color', new THREE.BufferAttribute(meteorColors, 3).setUsage(THREE.DynamicDrawUsage))
    const meteorMaterial = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: .88, depthWrite: false, blending: THREE.AdditiveBlending })
    const meteorLines = new THREE.LineSegments(meteorGeometry, meteorMaterial); meteorLines.frustumCulled = false; meteorLines.visible = false
    const meteorTrailGeometry = new THREE.PlaneGeometry(1, 1)
    const meteorTrailMaterial = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color('#d6f4ff') }, uOpacity: { value: .72 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0);}',
      fragmentShader: 'varying vec2 vUv;uniform vec3 uColor;uniform float uOpacity;void main(){float body=pow(clamp(vUv.x,0.0,1.0),1.8);float edge=1.0-smoothstep(.05,.5,abs(vUv.y-.5));float head=smoothstep(.82,1.0,vUv.x);float alpha=max(body*.78,head)*edge*uOpacity;if(alpha<.01)discard;gl_FragColor=vec4(uColor,alpha);}',
    })
    const meteorTrails = new THREE.InstancedMesh(meteorTrailGeometry, meteorTrailMaterial, 12); meteorTrails.instanceMatrix.setUsage(THREE.DynamicDrawUsage); meteorTrails.frustumCulled = false; meteorTrails.count = 0
    const meteorGroup = new THREE.Group(); meteorGroup.add(meteorLines, meteorTrails); scene.add(meteorGroup)
    const bubbleCount = 7
    const bubbleGeometry = new THREE.PlaneGeometry(1, 1)
    const bubbleMaterial = new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, blending: THREE.NormalBlending,
      vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0);}',
      fragmentShader: 'varying vec2 vUv;void main(){vec2 p=vUv-vec2(.5);float r=length(p)*2.0;if(r>1.0)discard;float rim=exp(-pow((r-.86)/.085,2.0));float soft=exp(-pow((r-.63)/.28,2.0));vec2 ray=normalize(vec2(-.65,.76));float sunSide=smoothstep(-.15,.8,dot(normalize(p+vec2(.0001)),ray));float sun=exp(-dot(p-vec2(-.17,.18),p-vec2(-.17,.18))*82.0);float glint=exp(-dot(p-vec2(-.25,.27),p-vec2(-.25,.27))*310.0);vec3 cool=vec3(.72,.96,1.0);vec3 warm=vec3(1.0,.965,.72);float alpha=rim*(.075+sunSide*.055)+soft*.01+sun*.07+glint*.19;vec3 tint=mix(cool,warm,clamp(sunSide*.58+sun+glint,0.0,1.0));gl_FragColor=vec4(tint,alpha);}',
    })
    const bubbles = new THREE.InstancedMesh(bubbleGeometry, bubbleMaterial, bubbleCount)
    bubbles.instanceMatrix.setUsage(THREE.DynamicDrawUsage); bubbles.frustumCulled = false; bubbles.renderOrder = 10
    const oceanGroup = new THREE.Group(); oceanGroup.visible = false; oceanGroup.renderOrder = -6
    oceanGroup.add(bubbles); scene.add(oceanGroup)
    const dummy = new THREE.Object3D(), color = new THREE.Color(), vector = new THREE.Vector3(), projected = new THREE.Vector3()
    const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2(), plane = new THREE.Plane(), intersection = new THREE.Vector3()
    const pickSphere = new THREE.Sphere(), pickPoint = new THREE.Vector3()
    const localRay = new THREE.Ray(), inverseNetwork = new THREE.Matrix4()
    const unitY = new THREE.Vector3(0, 1, 0)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let points: Record<string, Point3> = {}, structure = '', baseDistance = 800, width = 1, height = 1
    let liveCurves: THREE.QuadraticBezierCurve3[] = [], starData: CelestialStar[] = [], starKey = ''
    let quality = selectSpaceQuality(0, 1, devicePixelRatio || 1)
    let meteorEvent: MeteorEvent | null = null, meteorTimer: ReturnType<typeof setTimeout> | undefined, meteorSequence = 0, interacting = false
    const forcedMeteor = new URLSearchParams(location.search).get('debugCelestial')
    let forcedMeteorPlayed = false
    let previousNodes: NeuralNode[] | undefined, previousEdges: NeuralEdge[] | undefined, previousLive: boolean | undefined
    let geometryDirty = true, theme = '', raf = 0, dirty = true, last = -1000, disposed = false, visible = true, activeCount = 0, zoomLabel = -1
    let projectionKey = '', projectionDirty = true, draws = 0
    let water = stillWater(), waterX = 0, waterY = 0, waterLast = 0, waterClock = 0, workingCount = 0
    let lastClick: { id: string; x: number; y: number; at: number } | null = null
    let drag: { id: string; x: number; y: number; moved: boolean; pointer: number; gesture: NodeGesture; offset: THREE.Vector3 } | null = null
    const reset = () => {
      // 清掉上一轮旋转/平移的阻尼余量，重置后不继续漂移。
      const damping = controls.enableDamping
      controls.enableDamping = false; controls.update()
      water = stillWater(); waterX = 0; waterY = 0
      network.position.set(0, 0, 0); network.rotation.set(0, 0, 0); network.updateMatrixWorld(true)
      controls.target.set(0, 0, 0)
      camera.position.copy(new THREE.Vector3(.44, .31, 1).normalize().multiplyScalar(baseDistance))
      controls.update(); controls.enableDamping = damping; invalidate()
    }
    const zoomBy = (factor: number) => {
      const offset = camera.position.clone().sub(controls.target)
      offset.setLength(THREE.MathUtils.clamp(offset.length() / factor, controls.minDistance, controls.maxDistance))
      camera.position.copy(controls.target).add(offset); controls.update(); invalidate()
    }
    const resetScene = () => { points = spatialLayout(current.current.nodes, current.current.edges); geometryDirty = true; reset() }
    const measure = () => {
      const bounds = element.getBoundingClientRect()
      if (!bounds.width || !bounds.height) return
      width = bounds.width; height = bounds.height
      renderer.setSize(width, height, false)
      camera.aspect = width / height; camera.updateProjectionMatrix()
      baseDistance = spatialCameraDistance(points, camera.aspect)
      controls.minDistance = baseDistance / 2.5; controls.maxDistance = baseDistance / .35
      haloMaterial.uniforms.uFocal.value = height * renderer.getPixelRatio() / (2 * Math.tan(camera.fov * Math.PI / 360))
      geometryDirty = true
      reset()
    }
    const hit = (event: { clientX: number; clientY: number; target: EventTarget | null }) => {
      const bounds = canvas.getBoundingClientRect()
      pointer.set((event.clientX - bounds.left) / bounds.width * 2 - 1, -(event.clientY - bounds.top) / bounds.height * 2 + 1)
      camera.updateMatrixWorld()
      raycaster.setFromCamera(pointer, camera)
      network.updateMatrixWorld(true)
      inverseNetwork.copy(network.matrixWorld).invert()
      localRay.copy(raycaster.ray).applyMatrix4(inverseNetwork)
      const label = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId : undefined
      if (label) return label
      // 球体解析拾取保留真实深度顺序，避免每次移动遍历实例的三角面。
      let nearest = Infinity, picked: string | undefined
      for (const node of current.current.nodes) {
        const at = points[node.id]
        if (!at) continue
        pickSphere.center.set(at.x, at.y, at.z); pickSphere.radius = nodeRadius(node)
        if (localRay.intersectSphere(pickSphere, pickPoint)) {
          const distance = localRay.origin.distanceToSquared(pickPoint)
          if (distance < nearest) { nearest = distance; picked = node.id }
        }
      }
      return picked
    }
    const synchronize = () => {
      const p = current.current, next = topologyKey(p.nodes, p.edges)
      if (next !== structure) { points = spatialLayout(p.nodes, p.edges); structure = next; geometryDirty = true; measure() }
      if (previousNodes !== p.nodes || previousEdges !== p.edges || previousLive !== p.runtimeLive) geometryDirty = true
      previousNodes = p.nodes; previousEdges = p.edges; previousLive = p.runtimeLive
      const nextTheme = document.documentElement.dataset.theme || 'dark'
      if (nextTheme !== theme) {
        theme = nextTheme; geometryDirty = true
        if (theme === 'light') { clearMeteorTimer(); stopMeteor() } else scheduleMeteor()
      }
      invalidate()
    }
    const rebuildStars = (profile: SpaceQualityProfile, light: boolean) => {
      const nextKey = `${profile.name}:${light}`
      if (starKey === nextKey) return
      starKey = nextKey
      starData = buildStarField(celestialSeed('dsh-forge-v1.18'), profile)
      const positions: number[] = [], colors: number[] = [], sizes: number[] = [], alphas: number[] = [], phases: number[] = [], twinkles: number[] = [], layers: number[] = []
      const palette = light ? ['#7893aa', '#5f7f9d', '#947f70'] : ['#8bc8f4', '#d7efff', '#ffe2b8']
      for (const star of starData) {
        positions.push(star.x, star.y, star.z)
        color.set(palette[star.temperature]).multiplyScalar(star.brightness); colors.push(color.r, color.g, color.b)
        sizes.push(star.size); alphas.push(light ? star.brightness * .58 : star.brightness); phases.push(star.phase); twinkles.push(star.twinkle)
        layers.push(star.layer === 'near' ? 0 : star.layer === 'middle' ? 1 : 2)
      }
      starGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      starGeometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      starGeometry.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1))
      starGeometry.setAttribute('aAlpha', new THREE.Float32BufferAttribute(alphas, 1))
      starGeometry.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1))
      starGeometry.setAttribute('aTwinkle', new THREE.Float32BufferAttribute(twinkles, 1))
      starGeometry.setAttribute('aLayer', new THREE.Float32BufferAttribute(layers, 1))
      starGeometry.computeBoundingSphere()
      starMaterial.blending = light ? THREE.NormalBlending : THREE.AdditiveBlending
      starMaterial.needsUpdate = true
      element.dataset.stars = String(starData.length)
    }
    const rebuild = () => {
      const p = current.current, light = theme === 'light', nodes = new Map(p.nodes.map(node => [node.id, node]))
      quality = selectSpaceQuality(p.nodes.length, width, devicePixelRatio || 1)
      const ratio = quality.pixelRatio
      if (renderer.getPixelRatio() !== ratio) {
        renderer.setPixelRatio(ratio); renderer.setSize(width, height, false)
        haloMaterial.uniforms.uFocal.value = height * ratio / (2 * Math.tan(camera.fov * Math.PI / 360))
      }
      rebuildStars(quality, light)
      stars.visible = !light; oceanGroup.visible = light
      const hubBusy = p.runtimeLive && p.nodes.some(node => node.kind !== 'workspace' && node.activity === 'working')
      const poolIds: Record<MeshPoolKey, string[]> = { darkLow: [], darkHigh: [], litLow: [], litHigh: [] }
      activeCount = 0; workingCount = 0
      for (const node of p.nodes) {
        const at = points[node.id]; if (!at) continue
        const appearance = neuralAppearance(node, p.runtimeLive, light), high = node.kind === 'workspace' || node.kind === 'scene'
        const pool: MeshPoolKey = appearance.glowing ? high ? 'litHigh' : 'litLow' : high ? 'darkHigh' : 'darkLow'
        const mesh = meshPools[pool], ids = poolIds[pool]
        const index = ids.length; ids.push(node.id)
        dummy.position.set(at.x, at.y, at.z); dummy.scale.setScalar(nodeRadius(node)); dummy.quaternion.identity(); dummy.updateMatrix()
        mesh.setMatrixAt(index, dummy.matrix)
        color.set(appearance.color); if (light && appearance.glowing) color.multiplyScalar(.72)
        mesh.setColorAt(index, color)
        if (appearance.glowing) {
          const glow = waterGlow(node, p.runtimeLive, hubBusy)
          const pulse = workingPulse(node.id, 0)
          haloPositions.set([at.x, at.y, at.z], activeCount * 3)
          color.set(node.color); if (light) color.lerp(new THREE.Color('#fff7d6'), .72)
          haloColors.set([color.r, color.g, color.b], activeCount * 3)
          haloRadii[activeCount] = nodeRadius(node) * glow.radius
          haloStrengths[activeCount] = glow.strength
          haloWork[activeCount] = glow.working ? 1 : 0
          if (glow.working) workingCount++
          haloPulse.set([(celestialSeed(node.id) % 6283) / 1000, Math.PI * 2 / (pulse.periodMs / 1000)], activeCount * 2)
          activeCount++
        }
      }
      for (const [pool, mesh] of Object.entries(meshPools) as [MeshPoolKey, THREE.InstancedMesh][]) {
        mesh.count = poolIds[pool].length; mesh.instanceMatrix.needsUpdate = true
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
        mesh.computeBoundingSphere()
      }
      haloGeometry.setDrawRange(0, activeCount)
      for (const attribute of Object.values(haloGeometry.attributes)) attribute.needsUpdate = true
      const vertices: number[] = [], colors: number[] = []; liveCurves = []; let arrowCount = 0
      for (const edge of p.edges) {
        const a = points[edge.from], b = points[edge.to], from = nodes.get(edge.from), to = nodes.get(edge.to)
        if (!a || !b || !from || !to) continue
        const active = neuralAppearance(from, p.runtimeLive).glowing && neuralAppearance(to, p.runtimeLive).glowing
        const av = new THREE.Vector3(a.x, a.y, a.z), bv = new THREE.Vector3(b.x, b.y, b.z)
        const middle = av.clone().add(bv).multiplyScalar(.5); middle.y += (seedOf(`${edge.from}>${edge.to}`) % 21 - 10) * 2
        const curve = new THREE.QuadraticBezierCurve3(av, middle, bv)
        if (active && liveCurves.length < 12) liveCurves.push(curve)
        color.set(active ? '#6ebed4' : light ? '#a5b0c1' : '#3a5068')
        let previous = curve.getPoint(0)
        for (let i = 1; i <= 6; i++) { const at = curve.getPoint(i / 6); vertices.push(previous.x, previous.y, previous.z, at.x, at.y, at.z); colors.push(color.r, color.g, color.b, color.r, color.g, color.b); previous = at }
        if (edge.directed && arrowCount < 160) {
          dummy.position.copy(curve.getPoint(.79)); dummy.quaternion.setFromUnitVectors(unitY, curve.getTangent(.79).normalize()); dummy.scale.setScalar(active ? 1.3 : 1); dummy.updateMatrix(); arrows.setMatrixAt(arrowCount++, dummy.matrix)
        }
      }
      lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3)); lineGeometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      arrows.count = arrowCount; arrows.instanceMatrix.needsUpdate = true
      lineMaterial.opacity = light ? .36 : .42
      haloMaterial.uniforms.uStrength.value = light ? .95 : 1.28
      haloMaterial.blending = light ? THREE.NormalBlending : THREE.AdditiveBlending
      haloMaterial.needsUpdate = true
      waterMaterial.uniforms.uLight.value = light ? 1 : 0
      particleMaterial.color.set(light ? '#31788f' : '#9ed1e1'); particleMaterial.opacity = .6
      meteorMaterial.color.set(light ? '#4e7b99' : '#c7efff'); meteorMaterial.opacity = light ? .55 : .88
      meteorTrailMaterial.uniforms.uColor.value.set(light ? '#537f9b' : '#d6f4ff'); meteorTrailMaterial.uniforms.uOpacity.value = light ? .52 : .74
      ambient.color.set(light ? '#d7e8ef' : '#b9d6f0'); ambient.intensity = light ? 1.15 : .82
      key.color.set(light ? '#ffffff' : '#e9f4ff'); key.intensity = light ? .9 : .82
      litMaterial.emissive.set(light ? '#164c59' : '#27535d'); litMaterial.emissiveIntensity = light ? .24 : .35
      starMaterial.uniforms.uLight.value = light ? 1 : 0
      starMaterial.uniforms.uPixelRatio.value = ratio
      starMaterial.uniforms.uReduced.value = reduced.matches ? 1 : 0
      haloMaterial.uniforms.uReduced.value = reduced.matches ? 1 : 0
      projectionDirty = true
      geometryDirty = false
      element.dataset.glowing = String(activeCount); element.dataset.nodes = String(p.nodes.length)
      element.dataset.radiating = String(workingCount)
      element.dataset.quality = quality.name; element.dataset.pixelRatio = ratio.toFixed(2)
      element.dataset.environment = light ? 'ocean' : 'stars'
      element.dataset.bubbles = light ? String(bubbleCount) : '0'
      if (!meteorEvent) { element.dataset.celestial = reduced.matches ? 'reduced' : 'idle'; element.dataset.meteors = '0' }
    }
    const clearMeteorTimer = () => { if (meteorTimer !== undefined) clearTimeout(meteorTimer); meteorTimer = undefined }
    const stopMeteor = () => {
      meteorEvent = null; meteorLines.visible = false; meteorTrails.count = 0; meteorGeometry.setDrawRange(0, 0); element.dataset.meteors = '0'; element.dataset.celestial = reduced.matches ? 'reduced' : 'idle'
    }
    const startMeteor = (kind: MeteorKind) => {
      if (disposed || reduced.matches || document.hidden || !visible || interacting) return
      meteorEvent = buildMeteorEvent(celestialSeed(`meteor:${++meteorSequence}:${Math.round(performance.timeOrigin)}`), kind, performance.now())
      meteorGroup.position.copy(controls.target); meteorGroup.quaternion.copy(camera.quaternion)
      meteorLines.visible = true; element.dataset.celestial = kind; invalidate()
    }
    const scheduleMeteor = () => {
      clearMeteorTimer()
      if (disposed || theme === 'light' || reduced.matches || document.hidden || !visible || interacting || meteorEvent) return
      if (!forcedMeteorPlayed && (forcedMeteor === 'meteor' || forcedMeteor === 'shower')) {
        meteorTimer = setTimeout(() => { forcedMeteorPlayed = true; startMeteor(forcedMeteor === 'shower' ? 'shower' : 'single') }, 180)
        return
      }
      const schedule = nextMeteor(celestialSeed(`schedule:${meteorSequence}:${Math.round(performance.timeOrigin)}`), performance.now())
      meteorTimer = setTimeout(() => startMeteor(schedule.kind), Math.max(1, schedule.nextAt - performance.now()))
    }
    const updateMeteor = (time: number) => {
      if (!meteorEvent) return false
      const elapsed = time - meteorEvent.startedAt
      if (elapsed > meteorEvent.durationMs) { stopMeteor(); scheduleMeteor(); return false }
      const viewHeight = 2 * Math.tan(camera.fov * Math.PI / 360) * baseDistance, viewWidth = viewHeight * camera.aspect
      let count = 0
      for (const track of meteorEvent.tracks) {
        const progress = (elapsed - track.delayMs) / track.durationMs
        if (progress < 0 || progress > 1 || count >= 12) continue
        const head = THREE.MathUtils.smoothstep(progress, 0, 1), tail = Math.max(0, head - track.length)
        const offset = count * 6
        const tailX = (track.startX + track.deltaX * tail) * viewWidth * .5, tailY = (track.startY + track.deltaY * tail) * viewHeight * .5
        const headX = (track.startX + track.deltaX * head) * viewWidth * .5, headY = (track.startY + track.deltaY * head) * viewHeight * .5
        meteorPositions.set([tailX, tailY, track.depth * baseDistance, headX, headY, track.depth * baseDistance], offset)
        color.set(theme === 'light' ? '#6a8da7' : '#d6f4ff').multiplyScalar(track.brightness)
        meteorColors.set([color.r * .06, color.g * .06, color.b * .06, color.r, color.g, color.b], offset)
        dummy.position.set((tailX + headX) * .5, (tailY + headY) * .5, track.depth * baseDistance)
        dummy.rotation.set(0, 0, Math.atan2(headY - tailY, headX - tailX)); dummy.scale.set(Math.hypot(headX - tailX, headY - tailY), meteorEvent.kind === 'single' ? 4.4 : 3.2, 1); dummy.updateMatrix()
        meteorTrails.setMatrixAt(count, dummy.matrix)
        count++
      }
      meteorGeometry.setDrawRange(0, count * 2)
      meteorGeometry.attributes.position.needsUpdate = true; meteorGeometry.attributes.color.needsUpdate = true
      meteorLines.visible = count > 0
      meteorTrails.count = count; meteorTrails.instanceMatrix.needsUpdate = true
      element.dataset.meteors = String(count)
      return true
    }
    const updateOcean = (time: number) => {
      if (theme !== 'light') { oceanGroup.visible = false; return false }
      oceanGroup.visible = true; oceanGroup.position.copy(controls.target); oceanGroup.quaternion.copy(camera.quaternion)
      const distance = camera.position.distanceTo(controls.target)
      const viewHeight = 2 * Math.tan(camera.fov * Math.PI / 360) * distance, viewWidth = viewHeight * camera.aspect
      for (let index = 0; index < bubbleCount; index++) {
        const seed = celestialSeed(`ocean-bubble:${index}`), speed = .012 + seed % 8 / 1000
        const progress = reduced.matches ? (seed % 1000) / 1000 : ((seed % 1000) / 1000 + time / 1000 * speed) % 1
        const depth = .08 + (seed >>> 19) % 260 / 1000
        const size = viewHeight * (.026 + (seed >>> 14) % 23 / 1000) * (1 - depth * .45)
        dummy.position.set(((seed >>> 9) % 1000 / 1000 - .5) * viewWidth * .84, (-.58 + progress * 1.16) * viewHeight, -depth * distance)
        dummy.rotation.set(0, 0, reduced.matches ? 0 : Math.sin(time / 4200 + index) * .035)
        dummy.scale.set(size, size, 1); dummy.updateMatrix(); bubbles.setMatrixAt(index, dummy.matrix)
      }
      bubbles.instanceMatrix.needsUpdate = true
      return !reduced.matches
    }
    const draw = (time: number) => {
      if (geometryDirty) rebuild()
      const dt = waterLast ? Math.min(.08, (time - waterLast) / 1000) : 0
      waterLast = time
      if (reduced.matches) {
        water = stillWater(); waterX = 0; waterY = 0
        network.position.set(0, 0, 0); network.rotation.set(0, 0, 0)
      } else if (!interacting && !drag) {
        waterClock += dt
        water = stepWater(water, waterX, waterY, dt)
        const ambient = quality.name === 'eco' ? .55 : 1
        network.rotation.set(water.y * .032 + Math.sin(waterClock * .39) * .004 * ambient, water.x * .052 + Math.sin(waterClock * .31) * .006 * ambient, Math.sin(waterClock * .26) * .0025 * ambient)
        network.position.set(water.x * 3 + Math.sin(waterClock * .43) * 1.1 * ambient, -water.y * 2 + Math.cos(waterClock * .36) * .8 * ambient, 0)
      }
      network.updateMatrixWorld(true)
      waterMaterial.uniforms.uTime.value = waterClock
      waterMaterial.uniforms.uPointer.value.set(water.x, water.y)
      element.dataset.water = reduced.matches ? 'still' : interacting || drag ? 'held' : 'drifting'
      element.dataset.sway = `${network.rotation.x.toFixed(4)},${network.rotation.y.toFixed(4)}`
      const p = current.current, focus = p.hovered || p.selected
      const particleCount = reduced.matches ? 0 : liveCurves.length
      liveCurves.slice(0, particleCount).forEach((curve, index) => { curve.getPoint((time / 7000 + index / 32) % 1, vector); particlePositions.set([vector.x, vector.y, vector.z], index * 3) })
      particleGeometry.setDrawRange(0, particleCount); particleGeometry.attributes.position.needsUpdate = true
      starMaterial.uniforms.uTime.value = time / 1000
      haloMaterial.uniforms.uTime.value = time / 1000
      const baseEmissive = theme === 'light' ? .22 : .32
      litMaterial.emissiveIntensity = baseEmissive + (!reduced.matches && workingCount ? .08 * (.5 + .5 * Math.sin(time / 1200)) : 0)
      updateOcean(time); updateMeteor(time)
      renderer.render(scene, camera)
      element.dataset.draws = String(++draws)
      element.dataset.triangles = String(renderer.info.render.triangles)
      element.dataset.drawCalls = String(renderer.info.render.calls)
      const distance = camera.position.distanceTo(controls.target), zoom = baseDistance / distance
      const roundedZoom = Math.round(zoom * 100)
      if (zoomLabel !== roundedZoom) { zoomLabel = roundedZoom; p.onZoom(zoom) }
      const nextProjection = `${camera.position.toArray()}:${camera.quaternion.toArray()}:${network.rotation.toArray()}:${network.position.toArray()}:${width}:${height}:${p.selected}:${p.hovered}`
      if (!projectionDirty && projectionKey === nextProjection) return
      projectionKey = nextProjection; projectionDirty = false
      const focal = height / (2 * Math.tan(camera.fov * Math.PI / 360))
      const labelPlans:SpatialLabel[]=[]
      for (let i = 0; i < p.nodes.length; i++) {
        const node = p.nodes[i], at = points[node.id], label = labels.current.get(node.id)
        if (!at) continue
        vector.set(at.x, at.y, at.z).applyMatrix4(network.matrixWorld)
        projected.copy(vector).project(camera)
        const x = (projected.x + 1) * width / 2, y = (1 - projected.y) * height / 2
        const onScreen = projected.z > -1 && projected.z < 1 && x > -50 && x < width + 50 && y > -50 && y < height + 50
        const radius = nodeRadius(node) * focal / Math.max(1, camera.position.distanceTo(vector))
        const show = node.kind === 'workspace' || node.kind === 'scene' || ((node.kind === 'session' || node.kind === 'mission') && (p.nodes.length <= 60 || i < 24)) || node.id === focus || zoom > 1.7
        if (label) {
          const displayed = onScreen && show
          if (displayed) {
            labelPlans.push({id:node.id,x,y:y+radius*1.45+5,width:label.offsetWidth,height:label.offsetHeight,priority:node.id===focus?0:node.kind==='workspace'?1:node.kind==='session'?2:3})
            label.style.zIndex = String(Math.max(0, Math.round((1 - projected.z) * 10000)))
          }
          const opacity = displayed ? '1' : '0'
          if (label.style.opacity !== opacity) { label.style.opacity = opacity; label.style.pointerEvents = displayed ? 'auto' : 'none' }
        }
        if (node.id === p.selected) p.onAnchor({ x, y, radius, visible: onScreen, width, height })
      }
      for(const [id,at] of placeSpatialLabels(labelPlans,width,height)) {
        const label=labels.current.get(id)
        if(label)label.style.transform=`translate(${at.x}px,${at.y}px) translateX(-50%)`
      }
      element.dataset.camera = `${camera.position.x.toFixed(1)},${camera.position.y.toFixed(1)},${camera.position.z.toFixed(1)}`
    }
    function frame(time: number) {
      raf = 0
      if (disposed || document.hidden || !visible) return
      const changed = controls.update()
      if (controls.target.length() > 500) { controls.target.clampLength(0, 500); dirty = true }
      const animated = !reduced.matches // Water drift shares this one bounded, visibility-aware loop.
      const interval = dirty || changed ? 1000 / 30 : 1000 / (quality.name === 'eco' && !workingCount ? 12 : 20)
      if ((dirty || changed || animated) && time - last >= interval - .5) { last = time; dirty = false; draw(time) }
      // controls.update() 内会同步触发 change→invalidate，不能再排第二个循环。
      if (!raf && (dirty || changed || animated)) raf = requestAnimationFrame(frame)
    }
    function invalidate() { dirty = true; if (!raf && !disposed && !document.hidden && visible) raf = requestAnimationFrame(frame) }
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || event.shiftKey || !event.isPrimary || drag) return
      lastClick = null
      const id = hit(event), at = id && points[id]
      if (!id || !at) return
      controls.enabled = false; event.preventDefault(); event.stopPropagation()
      const worldPoint = new THREE.Vector3(at.x, at.y, at.z).applyMatrix4(network.matrixWorld)
      plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(vector), worldPoint)
      raycaster.ray.intersectPlane(plane, intersection)
      drag = { id, x: event.clientX, y: event.clientY, moved: false, pointer: event.pointerId, gesture: nodeGesture(event, performance.now()), offset: intersection.clone().sub(worldPoint) }
      element.setPointerCapture(event.pointerId)
    }
    const move = (event: PointerEvent) => {
      if (drag && event.pointerId === drag.pointer) {
        hit(event)
        if (raycaster.ray.intersectPlane(plane, intersection)) {
          network.worldToLocal(intersection.sub(drag.offset)).clampLength(0, 500); points[drag.id] = { x: intersection.x, y: intersection.y, z: intersection.z }
          if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 3) drag.moved = true
          geometryDirty = true; invalidate()
        }
      } else if (!event.buttons) {
        if (!reduced.matches && event.pointerType !== 'touch') {
          const bounds = canvas.getBoundingClientRect()
          waterX = THREE.MathUtils.clamp((event.clientX - bounds.left) / bounds.width * 2 - 1, -1, 1)
          waterY = THREE.MathUtils.clamp((event.clientY - bounds.top) / bounds.height * 2 - 1, -1, 1)
          invalidate()
        }
        const id = hit(event) || ''
        canvas.style.cursor = id ? 'pointer' : 'grab'
        if (id !== current.current.hovered) current.current.onHover(id)
      }
    }
    const release = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointer) return
      const selected = isNodeClick(drag.gesture, event, drag.moved, performance.now()) ? drag.id : ''; drag = null; controls.enabled = true
      if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId)
      if (selected) { lastClick = { id: selected, x: event.clientX, y: event.clientY, at: performance.now() }; current.current.onSelect(selected) }
      invalidate()
    }
    const cancel = () => {
      const pointer = drag?.pointer
      drag = null; lastClick = null; controls.enabled = true
      if (pointer !== undefined && element.hasPointerCapture(pointer)) element.releasePointerCapture(pointer)
      invalidate()
    }
    const lostCapture = () => { if (drag) cancel() }
    const leave = () => { waterX = 0; waterY = 0; if (!drag) current.current.onHover(''); invalidate() }
    const doubleClick = (event: MouseEvent) => {
      const recent = lastClick && performance.now() - lastClick.at < 500 && Math.hypot(event.clientX - lastClick.x, event.clientY - lastClick.y) < 8 ? lastClick.id : undefined
      const node = recent && current.current.nodes.find(node => node.id === recent)
      if (node) current.current.onOpen(node)
    }
    const contextMenu = (event: MouseEvent) => { event.preventDefault(); event.stopPropagation() }
    const keyboard = (event: KeyboardEvent) => {
      if (event.target !== canvas) return
      if (event.key === 'Home') { event.preventDefault(); resetScene() }
      if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomBy(1.15) }
      if (event.key === '-') { event.preventDefault(); zoomBy(1 / 1.15) }
      if (event.key.startsWith('Arrow')) {
        event.preventDefault()
        const spherical = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target))
        spherical.theta += event.key === 'ArrowLeft' ? .12 : event.key === 'ArrowRight' ? -.12 : 0
        spherical.phi = THREE.MathUtils.clamp(spherical.phi + (event.key === 'ArrowUp' ? -.1 : event.key === 'ArrowDown' ? .1 : 0), .12, Math.PI - .12)
        camera.position.setFromSpherical(spherical).add(controls.target); controls.update(); invalidate()
      }
    }
    const controlsStart = () => { interacting = true; clearMeteorTimer() }
    const controlsEnd = () => { interacting = false; scheduleMeteor(); invalidate() }
    const visibility = () => {
      cancel()
      cancelAnimationFrame(raf); raf = 0; geometryDirty = true
      waterLast = 0; waterX = 0; waterY = 0
      if (document.hidden || !visible || reduced.matches) { clearMeteorTimer(); stopMeteor() } else scheduleMeteor()
      invalidate()
    }
    const loss = (event: Event) => { event.preventDefault(); current.current.onUnavailable('三维图形上下文不可用，已切到二维备用视图') }
    controls.addEventListener('change', invalidate); controls.addEventListener('start', controlsStart); controls.addEventListener('end', controlsEnd)
    element.addEventListener('pointerdown', down, true); element.addEventListener('pointermove', move)
    element.addEventListener('pointerup', release); element.addEventListener('pointercancel', cancel); element.addEventListener('lostpointercapture', lostCapture)
    element.addEventListener('pointerleave', leave); element.addEventListener('dblclick', doubleClick); element.addEventListener('contextmenu', contextMenu)
    canvas.addEventListener('keydown', keyboard); canvas.addEventListener('webglcontextlost', loss)
    const resize = new ResizeObserver(measure); resize.observe(element)
    const intersectionObserver = new IntersectionObserver(entries => { visible = entries[0]?.isIntersecting ?? true; visibility() }); intersectionObserver.observe(element)
    const themeObserver = new MutationObserver(synchronize); themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    document.addEventListener('visibilitychange', visibility); reduced.addEventListener('change', visibility)
    window.addEventListener('blur', cancel); window.addEventListener('resize', cancel)
    props.apiRef.current = { reset: resetScene, zoomBy }; refresh.current = synchronize
    synchronize(); scheduleMeteor()
    return () => {
      disposed = true; cancelAnimationFrame(raf); clearMeteorTimer(); refresh.current = () => {}; props.apiRef.current = null
      resize.disconnect(); intersectionObserver.disconnect(); themeObserver.disconnect(); controls.dispose()
      element.removeEventListener('pointerdown', down, true); element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', release); element.removeEventListener('pointercancel', cancel); element.removeEventListener('lostpointercapture', lostCapture); element.removeEventListener('pointerleave', leave); element.removeEventListener('dblclick', doubleClick); element.removeEventListener('contextmenu', contextMenu)
      canvas.removeEventListener('keydown', keyboard); canvas.removeEventListener('webglcontextlost', loss)
      document.removeEventListener('visibilitychange', visibility); reduced.removeEventListener('change', visibility)
      window.removeEventListener('blur', cancel); window.removeEventListener('resize', cancel)
      for (const mesh of Object.values(meshPools)) mesh.dispose()
      arrows.dispose()
      meteorTrails.dispose()
      bubbles.dispose()
      for (const resource of [lowSphere, highSphere, darkMaterial, litMaterial, starGeometry, starMaterial, arrowGeometry, arrowMaterial, lineGeometry, lineMaterial, haloGeometry, haloMaterial, particleGeometry, particleMaterial, meteorGeometry, meteorMaterial, meteorTrailGeometry, meteorTrailMaterial, bubbleGeometry, bubbleMaterial, waterGeometry, waterMaterial]) resource.dispose()
      renderer.dispose(); canvas.remove()
    }
  }, [])

  return <div className="neural-spatial" ref={host} role="group" aria-label="指令台三维空间">
    <div className="neural-spatial-labels">{props.nodes.map(node => {
      const appearance = neuralAppearance(node, props.runtimeLive)
      const state = node.activity === 'working' && !appearance.glowing ? '待同步' : activityLabel(node)
      return <button key={node.id} ref={element => { if (element) labels.current.set(node.id, element); else labels.current.delete(node.id) }} data-node-id={node.id} data-glowing={appearance.glowing} className={`neural-spatial-label ${appearance.glowing ? 'glowing' : 'dormant'} ${node.id === props.selected ? 'selected' : ''}`} aria-label={`${categories.find(item => item.kind === node.kind)?.title} ${node.title}${state ? `，${state}` : ''}`} title={`${node.title}\n${state || '未运行'}\n${node.detail.slice(0, 150)}`} onClick={event => { if (!event.detail) props.onSelect(node.id) }} onFocus={() => props.onHover(node.id)} onBlur={() => props.onHover('')}><span>{node.kind === 'session' && node.title.includes('·') ? `${node.title.split('·')[0].slice(-4)} · ${node.title.split('·').at(-1)}` : node.title.length > 18 ? `${node.title.slice(0, 17)}…` : node.title}</span>{state && <small>{state}</small>}</button>
    })}</div>
  </div>
}
