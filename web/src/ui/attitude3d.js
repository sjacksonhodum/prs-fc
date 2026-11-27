// three.js attitude view. World is ENU with Z up; the rocket nose is body +Z,
// matching the telemetry quaternion convention, so q is applied directly.
import * as THREE from 'three';

export function createAttitudeView(container, { height = 300, grid = true } = {}) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 200);
  camera.up.set(0, 0, 1);
  camera.position.set(13, -15, 7);
  camera.lookAt(0, 0, 0);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const el = renderer.domElement;
  el.className = 'attitude-canvas';
  container.append(el);

  scene.add(new THREE.HemisphereLight(0xdfe6ee, 0x22262b, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(6, -8, 12);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xff9a4a, 0.6);
  rim.position.set(-8, 6, -4);
  scene.add(rim);

  if (grid) {
    const g = new THREE.GridHelper(24, 24, 0x353b42, 0x24292e);
    g.rotation.x = Math.PI / 2;
    g.position.z = -5.2;
    scene.add(g);
    const axes = new THREE.Group();
    const mk = (dir, color) => {
      const a = new THREE.ArrowHelper(new THREE.Vector3(...dir), new THREE.Vector3(0, 0, -5.2), 2.4, color, 0.35, 0.18);
      axes.add(a);
    };
    mk([1, 0, 0], 0x3a6f9e); // east
    mk([0, 1, 0], 0x4d8a63); // north
    scene.add(axes);
  }

  // Rocket built from primitives; dimensions loosely 54 mm airframe.
  const rocket = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: 0xd9dde1, roughness: 0.45, metalness: 0.1 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2a2f35, roughness: 0.6, metalness: 0.3 });
  const accent = new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.5, metalness: 0.05 });
  const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 6.4, 40), body);
  tube.rotation.x = Math.PI / 2;
  rocket.add(tube);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.42, 2.2, 40), accent);
  nose.rotation.x = Math.PI / 2;
  nose.position.z = 4.3;
  rocket.add(nose);
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.43, 0.35, 40), dark);
  band.rotation.x = Math.PI / 2;
  band.position.z = 1.2;
  rocket.add(band);
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.32, 0.4, 24), dark);
  nozzle.rotation.x = Math.PI / 2;
  nozzle.position.z = -3.4;
  rocket.add(nozzle);
  const finShape = new THREE.Shape();
  finShape.moveTo(0, 0);
  finShape.lineTo(1.25, -0.5);
  finShape.lineTo(1.25, -1.3);
  finShape.lineTo(0, -1.7);
  finShape.closePath();
  const finGeo = new THREE.ExtrudeGeometry(finShape, { depth: 0.06, bevelEnabled: false });
  for (let i = 0; i < 4; i++) {
    const fin = new THREE.Mesh(finGeo, i === 0 ? accent : dark);
    const holder = new THREE.Group();
    fin.rotation.x = Math.PI / 2;
    fin.position.set(0.4, 0.03, -1.5);
    holder.add(fin);
    holder.rotation.z = (i * Math.PI) / 2;
    rocket.add(holder);
  }
  // body axes indicator (X red-ish, Y green-ish) so roll is readable
  const marker = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 1.2), accent);
  marker.position.set(0.43, 0, 2.2);
  rocket.add(marker);
  rocket.scale.setScalar(0.85);
  scene.add(rocket);

  const q = new THREE.Quaternion();
  let raf = null;
  const render = () => {
    raf = null;
    renderer.render(scene, camera);
  };
  const request = () => (raf ??= requestAnimationFrame(render));

  const resize = () => {
    const w = container.clientWidth;
    const hh = container.clientHeight || height;
    renderer.setSize(w, hh, false);
    el.style.width = '100%';
    el.style.height = `${hh}px`;
    camera.aspect = w / hh;
    camera.updateProjectionMatrix();
    request();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  let yawOffset = 0;
  return {
    setQuaternion([w, x, y, z]) {
      q.set(x, y, z, w);
      if (yawOffset) q.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), yawOffset));
      rocket.quaternion.copy(q);
      request();
    },
    resetYaw(currentYawRad) {
      yawOffset = -currentYawRad;
    },
    dispose() {
      ro.disconnect();
      cancelAnimationFrame(raf);
      renderer.dispose();
      el.remove();
    },
  };
}
