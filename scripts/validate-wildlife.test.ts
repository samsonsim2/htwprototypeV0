import {test} from 'node:test';
import assert from 'node:assert/strict';
import {wildlifeAt} from '../src/components/ar/wildlife';
import {readFileSync} from 'node:fs';

test('wildlife appears only at the three intended stages',()=>{
  assert.equal(wildlifeAt('pin-1',false,false)?.kind,'Mynah-v5');
  assert.equal(wildlifeAt('pin-1',true,false),null);
  assert.equal(wildlifeAt('pin-11',false,false)?.kind,'Monitor');
  assert.equal(wildlifeAt('pin-12',false,false)?.kind,'Five-v2');
  for(const stop of ['pin-11b','pin-9','pin-10','pin-13']) assert.equal(wildlifeAt(stop,false,false),null);
  assert.equal(wildlifeAt('pin-12',false,true),null);
});

test('approved exports contain two animated animals, note artwork and compressed tree',()=>{
  for(const name of ['Mynah-v5','Monitor','Five-v2','Tembusu']){
    const bytes=readFileSync('public/wild/'+name+'.glb');
    const gltf=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
    if(name==='Five-v2'){
      assert.equal(gltf.materials[0].name,'Tembusu');
      assert.ok(gltf.images.length);
    } else if(name==='Tembusu') assert.ok(gltf.extensionsUsed.includes('KHR_draco_mesh_compression'));
    else {
      assert.ok(gltf.animations[0].channels.length);
      assert.ok(gltf.skins.length);
      assert.ok(gltf.images.length>=2);
    }
  }
});
