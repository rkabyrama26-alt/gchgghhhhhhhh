import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  CAVE_TUNNEL_NETWORK,
  SECRET_UNDERGROUND_TUNNEL,
  getWalkableElevationAt,
  shouldUnitEngageHostileTarget,
} from './rules';
import type { CaveArsenalKind } from './types';

export interface CaveHostileTarget {
  id: string;
  x: number;
  y: number;
  z: number;
  isActiveThreat: boolean;
  hp: number;
}

interface CaveChunk {
  group: THREE.Group;
  bounds: THREE.Sphere;
  isPortalChunk: boolean;
}

export interface DeployedCaveArsenalUnit {
  id: string;
  kind: CaveArsenalKind;
  lod: THREE.LOD;
  turretPivot: THREE.Group;
  x: number;
  y: number;
  z: number;
  yaw: number;
  targetX: number;
  targetZ: number;
  cooldown: number;
  active: boolean;
}

function buildCaveArsenalVehicleLod(kind: CaveArsenalKind): {
  lod: THREE.LOD;
  turretPivot: THREE.Group;
} {
  const lod = new THREE.LOD();
  const hi = new THREE.Group();
  const lo = new THREE.Group();

  const hullMat = new THREE.MeshStandardMaterial({
    color: kind === 'ballistic_erector' ? 0x3b4536 : kind === 'sam_shield' ? 0x334155 : 0x454e38,
    roughness: 0.56,
    metalness: 0.34,
  });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x161920, roughness: 0.42, metalness: 0.72 });
  const missileMat = new THREE.MeshStandardMaterial({ color: 0xdbe2ea, roughness: 0.3, metalness: 0.35 });
  const warheadMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.35 });

  // Heavy 8x8 Armored Chassis
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.85, 9.6), darkMat);
  chassis.position.y = 1.25;
  hi.add(chassis);

  const cab = new THREE.Mesh(new THREE.BoxGeometry(2.9, 1.55, 2.5), hullMat);
  cab.position.set(0, 2.1, -3.3);
  hi.add(cab);

  const wheelGeo = new THREE.CylinderGeometry(0.72, 0.72, 0.48, 10).rotateZ(Math.PI * 0.5);
  for (const wz of [-3.4, -1.2, 1.3, 3.6]) {
    for (const wx of [-1.55, 1.55]) {
      const w = new THREE.Mesh(wheelGeo, darkMat);
      w.position.set(wx, 0.72, wz);
      hi.add(w);
    }
  }

  const turretPivot = new THREE.Group();
  turretPivot.position.set(0, 1.9, 1.25);

  if (kind === 'mlrs_heavy') {
    const rack = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.45, 4.6), hullMat);
    rack.rotation.x = 0.28;
    rack.position.set(0, 0.95, 0);
    turretPivot.add(rack);
    for (let r = -1; r <= 1; r++) {
      for (let c = -1; c <= 1; c++) {
        const tube = new THREE.Mesh(
          new THREE.CylinderGeometry(0.18, 0.18, 4.8, 7).rotateX(Math.PI * 0.5 + 0.28),
          darkMat,
        );
        tube.position.set(c * 0.58, 0.95 + r * 0.42, 0);
        turretPivot.add(tube);
      }
    }
  } else if (kind === 'ballistic_erector') {
    const cradle = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.85, 6.4), darkMat);
    cradle.rotation.x = 0.45;
    cradle.position.set(0, 1.65, 0.2);
    turretPivot.add(cradle);
    const missileBody = new THREE.Mesh(
      new THREE.CylinderGeometry(0.48, 0.52, 6.6, 12).rotateX(Math.PI * 0.5 + 0.45),
      missileMat,
    );
    missileBody.position.set(0, 1.95, 0.2);
    turretPivot.add(missileBody);
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(0.48, 1.4, 12).rotateX(-Math.PI * 0.5 + 0.45),
      warheadMat,
    );
    cone.position.set(0, 3.45, -2.55);
    turretPivot.add(cone);
  } else {
    // 'sam_shield': Quad Vertical SAM Canisters + Rotating Radar Mast
    const radarMast = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.9, 0.45), darkMat);
    radarMast.position.set(0, 2.35, -1.6);
    turretPivot.add(radarMast);
    for (const cx of [-0.75, -0.25, 0.25, 0.75]) {
      const canister = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.26, 4.6, 8), missileMat);
      canister.rotation.x = 0.25;
      canister.position.set(cx, 1.65, 0.6);
      turretPivot.add(canister);
    }
  }
  hi.add(turretPivot);

  const loBox = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.6, 9.6), hullMat);
  loBox.position.y = 1.6;
  lo.add(loBox);

  lod.addLevel(hi, 0);
  lod.addLevel(lo, 220);
  return { lod, turretPivot };
}

export class CaveTunnelSystem {
  public readonly root = new THREE.Group();
  public readonly chunks: CaveChunk[] = [];
  public readonly deployedUnits: DeployedCaveArsenalUnit[] = [];

  private readonly lightMat = new THREE.MeshBasicMaterial({ color: 0xfde68a });
  private readonly rockMat = new THREE.MeshStandardMaterial({
    color: 0x3b352e,
    roughness: 0.94,
    metalness: 0.04,
    flatShading: true,
  });
  private readonly concreteMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.84,
    metalness: 0.14,
  });
  private readonly steelRibMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.48,
    metalness: 0.68,
  });
  private readonly portalSignMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });

  private deployCounter = 0;

  constructor() {
    const c = CAVE_TUNNEL_NETWORK;
    const spineW = c.spineMaxX - c.spineMinX;
    const spineMidX = (c.spineMinX + c.spineMaxX) * 0.5;
    const tunnelH = c.ceilingY - c.floorY;

    // Split the 2,485m main cave corridor into 11 spatial chunks (~210m each) for fast 60 FPS culling
    const zStart = c.southConnectZ; // 525
    const zEnd = c.northExitRampStartZ; // -1685
    const numSpineChunks = 11;
    const chunkLen = (zStart - zEnd) / numSpineChunks;

    const ribGeo = mergeGeometries([
      new THREE.BoxGeometry(0.9, tunnelH, 0.9).translate(-spineW * 0.5 + 0.5, tunnelH * 0.5, 0),
      new THREE.BoxGeometry(0.9, tunnelH, 0.9).translate(spineW * 0.5 - 0.5, tunnelH * 0.5, 0),
      new THREE.BoxGeometry(spineW, 0.85, 0.9).translate(0, tunnelH - 0.42, 0),
    ])!;
    const lampGeo = new THREE.BoxGeometry(3.8, 0.16, 0.55);
    const dummy = new THREE.Object3D();

    for (let ch = 0; ch < numSpineChunks; ch++) {
      const cz1 = zStart - ch * chunkLen;
      const cz2 = cz1 - chunkLen;
      const midZ = (cz1 + cz2) * 0.5;
      const len = Math.abs(cz1 - cz2) + 2;

      const chGroup = new THREE.Group();
      const floor = new THREE.Mesh(new THREE.BoxGeometry(spineW, 0.5, len), this.concreteMat);
      floor.position.set(spineMidX, c.floorY - 0.25, midZ);
      floor.receiveShadow = true;
      chGroup.add(floor);

      const ceiling = new THREE.Mesh(new THREE.BoxGeometry(spineW + 4, 0.9, len), this.rockMat);
      ceiling.position.set(spineMidX, c.ceilingY + 0.45, midZ);
      chGroup.add(ceiling);

      // Left/Right jagged rock walls (leave gaps where cavern hubs or cross-junction open)
      for (const side of [-1, 1]) {
        const wall = new THREE.Mesh(new THREE.BoxGeometry(2.2, tunnelH + 1, len), this.rockMat);
        wall.position.set(spineMidX + side * (spineW * 0.5 + 1.1), c.floorY + tunnelH * 0.5, midZ);
        chGroup.add(wall);
      }

      // Instanced Steel Arch Ribs & Ceiling Lamps inside this chunk
      const ribStep = 22;
      const ribCount = Math.max(1, Math.floor(len / ribStep));
      const ribInst = new THREE.InstancedMesh(ribGeo, this.steelRibMat, ribCount);
      const lampInst = new THREE.InstancedMesh(lampGeo, this.lightMat, ribCount);
      for (let r = 0; r < ribCount; r++) {
        const rz = cz1 - (r + 0.5) * (len / ribCount);
        dummy.position.set(spineMidX, c.floorY, rz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        ribInst.setMatrixAt(r, dummy.matrix);

        dummy.position.set(spineMidX, c.ceilingY - 0.14, rz);
        dummy.updateMatrix();
        lampInst.setMatrixAt(r, dummy.matrix);
      }
      ribInst.instanceMatrix.needsUpdate = true;
      lampInst.instanceMatrix.needsUpdate = true;
      chGroup.add(ribInst, lampInst);

      this.root.add(chGroup);
      this.chunks.push({
        group: chGroup,
        bounds: new THREE.Sphere(new THREE.Vector3(spineMidX, -3.5, midZ), len * 0.68),
        isPortalChunk: false,
      });
    }

    // Junction linking SECRET_UNDERGROUND_TUNNEL (-292) -> Cave Spine (-328) + West Branch (-310..-595)
    {
      const branchGroup = new THREE.Group();
      const jMinX = c.spineMinX;
      const jMaxX = SECRET_UNDERGROUND_TUNNEL.maxX;
      const jFloor = new THREE.Mesh(new THREE.BoxGeometry(jMaxX - jMinX + 4, 0.5, 64), this.concreteMat);
      jFloor.position.set((jMinX + jMaxX) * 0.5, c.floorY - 0.25, 493);
      branchGroup.add(jFloor);
      const jCeil = new THREE.Mesh(new THREE.BoxGeometry(jMaxX - jMinX + 8, 1.0, 64), this.rockMat);
      jCeil.position.set((jMinX + jMaxX) * 0.5, c.ceilingY + 0.5, 493);
      branchGroup.add(jCeil);

      // West Mountain Branch (-310..-595 at z=-820)
      const wbLen = c.westBranchMaxX - c.westPortalX + 4;
      const wbMidX = (c.westPortalX + c.westBranchMaxX) * 0.5;
      const wbW = c.westBranchMaxZ - c.westBranchMinZ;
      const wbFloor = new THREE.Mesh(new THREE.BoxGeometry(wbLen, 0.5, wbW), this.concreteMat);
      wbFloor.position.set(wbMidX, c.floorY - 0.25, -820);
      branchGroup.add(wbFloor);
      const wbCeil = new THREE.Mesh(new THREE.BoxGeometry(wbLen, 1.0, wbW + 4), this.rockMat);
      wbCeil.position.set(wbMidX, c.ceilingY + 0.5, -820);
      branchGroup.add(wbCeil);

      this.root.add(branchGroup);
      this.chunks.push({
        group: branchGroup,
        bounds: new THREE.Sphere(new THREE.Vector3(-420, -3.5, -200), 760),
        isPortalChunk: false,
      });
    }

    // 3 Wide Fortified Mountain Cavern Hubs (Alpha, Beta, Gamma) with Modern Parked Arsenals
    for (const hub of c.caverns) {
      const hubGroup = new THREE.Group();
      const w = hub.maxX - hub.minX;
      const d = hub.maxZ - hub.minZ;
      const floor = new THREE.Mesh(new THREE.BoxGeometry(w, 0.5, d), this.concreteMat);
      floor.position.set(hub.centerX, c.floorY - 0.25, hub.centerZ);
      floor.receiveShadow = true;
      hubGroup.add(floor);

      const vaultRoof = new THREE.Mesh(new THREE.BoxGeometry(w + 4, 1.4, d + 4), this.rockMat);
      vaultRoof.position.set(hub.centerX, c.ceilingY + 1.4, hub.centerZ);
      hubGroup.add(vaultRoof);

      const westWall = new THREE.Mesh(new THREE.BoxGeometry(2.4, tunnelH + 2, d), this.rockMat);
      westWall.position.set(hub.minX - 1.2, c.floorY + tunnelH * 0.5, hub.centerZ);
      hubGroup.add(westWall);

      for (const lz of [-d * 0.3, 0, d * 0.3]) {
        const strip = new THREE.Mesh(new THREE.BoxGeometry(w * 0.65, 0.16, 0.7), this.lightMat);
        strip.position.set(hub.centerX, c.ceilingY + 0.4, hub.centerZ + lz);
        hubGroup.add(strip);
      }

      // Park 3 high-detail modern heavy weapons systems inside each cavern hub
      for (let k = -1; k <= 1; k++) {
        const { lod } = buildCaveArsenalVehicleLod(hub.arsenalKind);
        lod.position.set(hub.centerX - 12, c.floorY, hub.centerZ + k * 24);
        lod.rotation.y = -Math.PI * 0.5;
        hubGroup.add(lod);
      }

      this.root.add(hubGroup);
      this.chunks.push({
        group: hubGroup,
        bounds: new THREE.Sphere(new THREE.Vector3(hub.centerX, -3.5, hub.centerZ), Math.max(w, d) * 0.7),
        isPortalChunk: false,
      });
    }

    // 2 Surface Mountain Entrance Portals (Far North Mountain Exit z=-1745 & West Mountain Portal x=-645)
    const buildSurfacePortal = (px: number, pz: number, rotY: number) => {
      const pGroup = new THREE.Group();
      pGroup.position.set(px, 0, pz);
      pGroup.rotation.y = rotY;

      const arch = new THREE.Mesh(new THREE.BoxGeometry(c.portalHalfW * 2 + 8, 9.5, 16), this.rockMat);
      arch.position.set(0, 4.75, 4);
      pGroup.add(arch);

      const ramp = new THREE.Mesh(new THREE.BoxGeometry(c.portalHalfW * 2, 0.5, 62), this.concreteMat);
      ramp.rotation.x = 0.125;
      ramp.position.set(0, c.floorY * 0.5, 30);
      pGroup.add(ramp);

      const beaconBar = new THREE.Mesh(new THREE.BoxGeometry(12, 0.36, 0.5), this.portalSignMat);
      beaconBar.position.set(0, 6.2, -4.1);
      pGroup.add(beaconBar);

      this.root.add(pGroup);
      this.chunks.push({
        group: pGroup,
        bounds: new THREE.Sphere(new THREE.Vector3(px, 2, pz), 75),
        isPortalChunk: true,
      });
    };
    buildSurfacePortal(c.farNorthPortalX, c.farNorthPortalTopZ, 0);
    buildSurfacePortal(c.westPortalTopX, -820, -Math.PI * 0.5);
  }

  public summonCaveArsenal(
    kind: CaveArsenalKind,
    destX: number,
    destZ: number,
  ): number {
    const c = CAVE_TUNNEL_NETWORK;
    // Choose closest mountain portal to destination
    const northDist = Math.hypot(destX - c.farNorthPortalX, destZ - c.farNorthPortalTopZ);
    const westDist = Math.hypot(destX - c.westPortalTopX, destZ - -820);
    const spawnFromNorth = northDist <= westDist;
    const originX = spawnFromNorth ? c.farNorthPortalX : c.westPortalTopX - 6;
    const originZ = spawnFromNorth ? c.farNorthPortalTopZ - 6 : -820;

    let spawned = 0;
    for (let i = 0; i < 4; i++) {
      if (this.deployedUnits.length >= 24) break;
      const { lod, turretPivot } = buildCaveArsenalVehicleLod(kind);
      const sx = originX + (i - 1.5) * 8;
      const sz = originZ + (spawnFromNorth ? -i * 12 : (i % 2 === 0 ? -8 : 8));
      const sy = getWalkableElevationAt(sx, sz, 0);
      lod.position.set(sx, sy, sz);
      this.root.add(lod);
      this.deployedUnits.push({
        id: `cave_unit_${++this.deployCounter}`,
        kind,
        lod,
        turretPivot,
        x: sx,
        y: sy,
        z: sz,
        yaw: Math.atan2(-(destX - sx), -(destZ - sz)),
        targetX: destX + ((i % 2 === 0 ? -1 : 1) * (14 + i * 6)),
        targetZ: destZ + (Math.floor(i / 2) * 14),
        cooldown: 0.4 + i * 0.25,
        active: true,
      });
      spawned++;
    }
    return spawned;
  }

  public updateCullingAndUnits(
    dt: number,
    frustum: THREE.Frustum,
    camX: number,
    camZ: number,
    playerY: number,
    playerZ: number,
    warDeclared: boolean,
    hostiles: ReadonlyArray<CaveHostileTarget>,
    onFireMissile?: (
      unit: DeployedCaveArsenalUnit,
      target: CaveHostileTarget,
    ) => void,
  ): void {
    const playerUnderground = playerY < -0.5;
    for (let i = 0; i < this.chunks.length; i++) {
      const ch = this.chunks[i];
      if (ch.isPortalChunk) {
        const d = Math.hypot(ch.bounds.center.x - camX, ch.bounds.center.z - camZ);
        ch.group.visible = d < 750 && frustum.intersectsSphere(ch.bounds);
      } else if (!playerUnderground) {
        ch.group.visible = false;
      } else {
        const dz = Math.abs(ch.bounds.center.z - playerZ);
        ch.group.visible = dz < 680 && frustum.intersectsSphere(ch.bounds);
      }
    }

    for (let i = 0; i < this.deployedUnits.length; i++) {
      const u = this.deployedUnits[i];
      if (!u.active) continue;
      u.cooldown = Math.max(0, u.cooldown - dt);

      const dx = u.targetX - u.x;
      const dz = u.targetZ - u.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 3.5) {
        const desiredYaw = Math.atan2(-dx, -dz);
        u.yaw = desiredYaw;
        const step = Math.min(dist, 16 * dt);
        u.x += (dx / dist) * step;
        u.z += (dz / dist) * step;
        u.y = getWalkableElevationAt(u.x, u.z, u.y);
      }
      u.lod.position.set(u.x, u.y, u.z);
      u.lod.rotation.set(0, u.yaw, 0);

      // Strictly engage confirmed hostile threats outside Iraq homeland ONLY (zero random firing!)
      if (hostiles.length > 0) {
        let bestTarget: CaveHostileTarget | null = null;
        let bestDist = u.kind === 'ballistic_erector' ? 1400 : 320;
        for (let h = 0; h < hostiles.length; h++) {
          const tgt = hostiles[h];
          if (tgt.hp <= 0) continue;
          if (
            !shouldUnitEngageHostileTarget({
              shooterFaction: 'ally',
              targetExists: tgt.isActiveThreat,
              targetX: tgt.x,
              targetZ: tgt.z,
              warActiveOrOrdered: warDeclared,
            })
          ) {
            continue;
          }
          const d = Math.hypot(tgt.x - u.x, tgt.z - u.z);
          if (d < bestDist) {
            bestDist = d;
            bestTarget = tgt;
          }
        }
        if (bestTarget && u.cooldown <= 0 && onFireMissile) {
          u.cooldown = u.kind === 'ballistic_erector' ? 5.5 : 2.6;
          u.turretPivot.rotation.y = Math.atan2(-(bestTarget.x - u.x), -(bestTarget.z - u.z)) - u.yaw;
          onFireMissile(u, bestTarget);
        }
      }
    }
  }
}
