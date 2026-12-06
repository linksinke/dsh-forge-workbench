import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

/** 工作区三维视口：直接加载作品目录里的 model.glb，提供旋转/缩放/线框/网格。 */
export function SceneViewport({ glbBase64, background = '#111419', onError }: {
  glbBase64?: string
  background?: string
  onError?: (message: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const frame = useRef<number>(0)
  const scene = useRef<THREE.Scene | undefined>(undefined)
  const renderer = useRef<THREE.WebGLRenderer | undefined>(undefined)
  const camera = useRef<THREE.PerspectiveCamera | undefined>(undefined)
  const controls = useRef<OrbitControls | undefined>(undefined)
  const grid = useRef<THREE.GridHelper | undefined>(undefined)
  const model = useRef<THREE.Object3D | undefined>(undefined)
  const [wireframe, setWireframe] = useState(false)
  const [spin, setSpin] = useState(false)
  const [gridOn, setGridOn] = useState(true)
  const [empty, setEmpty] = useState(true)

  useEffect(() => {
    const element = host.current
    if (!element) return
    const renderer3 = new THREE.WebGLRenderer({ antialias: true })
    renderer3.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer3.outputColorSpace = THREE.SRGBColorSpace
    renderer3.toneMapping = THREE.ACESFilmicToneMapping
    renderer3.toneMappingExposure = 1.05
    renderer3.shadowMap.enabled = true
    renderer3.shadowMap.type = THREE.PCFSoftShadowMap
    element.appendChild(renderer3.domElement)
    renderer3.domElement.style.display = 'block'
    renderer3.domElement.style.width = '100%'
    renderer3.domElement.style.height = '100%'

    const scene3 = new THREE.Scene()
    scene3.background = new THREE.Color(background)
    const camera3 = new THREE.PerspectiveCamera(45, 1, 0.05, 5000)
    camera3.position.set(6, 4, 8)

    const hemi = new THREE.HemisphereLight(0xa8c0e0, 0x0a0d12, 1.15)
    scene3.add(hemi)
    const key = new THREE.DirectionalLight(0xffffff, 2.6)
    key.position.set(7, 12, 9)
    key.castShadow = true
    key.shadow.mapSize.set(1024, 1024)
    key.shadow.camera.near = 0.5
    key.shadow.camera.far = 60
    key.shadow.camera.left = -14
    key.shadow.camera.right = 14
    key.shadow.camera.top = 14
    key.shadow.camera.bottom = -14
    key.shadow.bias = -0.0006
    scene3.add(key)
    const rim = new THREE.DirectionalLight(0x6f8bff, 1.1)
    rim.position.set(-9, 6, -7)
    scene3.add(rim)

    const floor = new THREE.Mesh(new THREE.CircleGeometry(60, 48), new THREE.ShadowMaterial({ opacity: 0.32 }))
    floor.rotation.x = -Math.PI / 2
    floor.position.y = -0.002
    floor.receiveShadow = true
    scene3.add(floor)

    const grid3 = new THREE.GridHelper(40, 40, 0x2a3342, 0x1b2230)
    scene3.add(grid3)
    grid.current = grid3

    const controls3 = new OrbitControls(camera3, renderer3.domElement)
    controls3.enableDamping = true
    controls3.dampingFactor = 0.08
    controls3.maxPolarAngle = Math.PI * 0.495
    controls3.minDistance = 0.4

    scene.current = scene3
    renderer.current = renderer3
    camera.current = camera3
    controls.current = controls3

    const resize = () => {
      const width = element.clientWidth || 1
      const height = element.clientHeight || 1
      renderer3.setSize(width, height, false)
      camera3.aspect = width / height
      camera3.updateProjectionMatrix()
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(element)

    let alive = true
    const tick = () => {
      if (!alive) return
      frame.current = requestAnimationFrame(tick)
      controls3.update()
      renderer3.render(scene3, camera3)
    }
    tick()

    return () => {
      alive = false
      cancelAnimationFrame(frame.current)
      observer.disconnect()
      controls3.dispose()
      disposeTree(model.current)
      disposeTree(scene3)
      renderer3.dispose()
      if (renderer3.domElement.parentElement === element) element.removeChild(renderer3.domElement)
    }
  }, [background])

  useEffect(() => {
    const scene3 = scene.current
    const camera3 = camera.current
    const controls3 = controls.current
    if (!scene3 || !camera3 || !controls3) return
    if (model.current) {
      scene3.remove(model.current)
      disposeTree(model.current)
      model.current = undefined
    }
    if (!glbBase64) { setEmpty(true); return }
    let alive = true
    const bytes = base64ToArrayBuffer(glbBase64)
    new GLTFLoader().parse(bytes, '', gltf => {
      if (!alive) return
      const root = gltf.scene
      root.traverse(object => {
        const mesh = object as THREE.Mesh
        if ((mesh as THREE.Mesh).isMesh) {
          mesh.castShadow = true
          mesh.receiveShadow = true
          const material = mesh.material as THREE.MeshStandardMaterial | THREE.MeshStandardMaterial[]
          for (const item of Array.isArray(material) ? material : [material]) {
            if (item) item.side = THREE.FrontSide
          }
        }
      })
      scene3.add(root)
      model.current = root
      frameObject(root, camera3, controls3, scene3)
      setEmpty(false)
    }, error => {
      const detail = String((error as unknown as Error)?.message || error).slice(0, 200)
      if (alive) { setEmpty(true); onError?.(`三维视图解析失败：${detail}`) }
    })
    return () => { alive = false }
  }, [glbBase64])

  useEffect(() => {
    const root = model.current
    if (!root) return
    root.traverse(object => {
      const mesh = object as THREE.Mesh
      if (!(mesh as THREE.Mesh).isMesh) return
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const material of materials) if (material) { (material as THREE.MeshStandardMaterial).wireframe = wireframe }
    })
  }, [wireframe, empty])

  useEffect(() => { if (grid.current) grid.current.visible = gridOn }, [gridOn])
  useEffect(() => {
    const controls3 = controls.current
    if (!controls3) return
    controls3.autoRotate = spin
    controls3.autoRotateSpeed = 1.4
  }, [spin])

  function reset() {
    const root = model.current
    if (!root || !camera.current || !controls.current || !scene.current) return
    frameObject(root, camera.current, controls.current, scene.current)
  }

  return <div className="scene-viewport">
    <div className="scene-stage" ref={host}>
      {empty && <div className="scene-empty">还没有 model.glb · 让 Agent 生成后点「同步」</div>}
      <div className="scene-toolbar overlay">
        <button type="button" title="自动环绕" aria-pressed={spin} onClick={() => setSpin(value => !value)}>环绕</button>
        <button type="button" title="线框显示" aria-pressed={wireframe} onClick={() => setWireframe(value => !value)}>线框</button>
        <button type="button" title="显示网格" aria-pressed={gridOn} onClick={() => setGridOn(value => !value)}>网格</button>
        <button type="button" title="复位视角" onClick={reset}>复位</button>
      </div>
    </div>
  </div>
}

function frameObject(root: THREE.Object3D, camera: THREE.PerspectiveCamera, controls: OrbitControls, scene: THREE.Scene) {
  const box = new THREE.Box3().setFromObject(root)
  if (box.isEmpty()) return
  const size = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())
  const radius = Math.max(size.length() * 0.5, 0.5)
  const fov = (camera.fov * Math.PI) / 180
  const distance = (radius / Math.tan(fov / 2)) * 1.35
  const direction = new THREE.Vector3(0.72, 0.46, 0.9).normalize()
  camera.position.copy(center).addScaledVector(direction, distance)
  camera.near = Math.max(distance / 900, 0.01)
  camera.far = distance * 60
  camera.updateProjectionMatrix()
  controls.target.copy(center)
  controls.minDistance = radius * 0.35
  controls.maxDistance = distance * 8
  controls.update()
  const grid = scene.children.find(child => child instanceof THREE.GridHelper) as THREE.GridHelper | undefined
  if (grid) {
    grid.position.y = box.min.y
    const extent = Math.max(radius * 6, 2)
    grid.scale.setScalar(extent / 20)
  }
}

function disposeTree(root?: THREE.Object3D) {
  if (!root) return
  root.traverse(object => {
    const mesh = object as THREE.Mesh
    if (!(mesh as THREE.Mesh).isMesh) return
    mesh.geometry?.dispose()
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const material of materials) {
      if (!material) continue
      for (const value of Object.values(material as unknown as Record<string, unknown>)) {
        if (value && (value as THREE.Texture).isTexture) (value as THREE.Texture).dispose()
      }
      material.dispose()
    }
  })
}

function base64ToArrayBuffer(value: string) {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}
