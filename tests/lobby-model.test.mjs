import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, normalizeCode, validCode, validateCategory, validateConfig, lobbyError } from '../src/features/lobby/model.ts';
import { validateNickname } from '../src/constants/game.ts';

test('room codes normalize without accepting malformed or Unicode lookalikes', () => {
  assert.equal(normalizeCode(' ab12cd '), 'AB12CD');
  assert.equal(validCode(' ab12cd '), true);
  for (const code of ['', 'ABC', 'ABCDEFG', 'АБВ123', 'AB!123', 'AB 123']) assert.equal(validCode(code), false);
});
test('all supported configurations are accepted', () => {
  for (const rounds of [3,5,10,15]) for (const duration of [30,60,90,120]) for (const mode of ['stop','timed']) {
    assert.equal(validateConfig({ ...DEFAULT_CONFIG, rounds, duration, mode }), null);
  }
});
test('configuration rejects unsupported values, capacity and invalid category lists', () => {
  for (const patch of [{rounds:4},{duration:45},{mode:'other'},{maxPlayers:1},{maxPlayers:13},{maxPlayers:2.5},{categories:[]},{categories:['Град','град']},{categories:[' Град']},{categories:['a']},{categories:['a'.repeat(25)]},{categories:['<script>']},{categories:Array.from({length:13},(_,i)=>`Име ${i}`)}]) {
    assert.equal(typeof validateConfig({ ...DEFAULT_CONFIG, ...patch }), 'string');
  }
  assert.equal(validateCategory('Музички инструмент'), true);
  assert.equal(validateCategory('Јадење'), true);
});
test('nicknames support Macedonian and enforce bounds and allowed characters', () => {
  assert.equal(validateNickname('  Ѓорѓи_7  '), null);
  for (const name of ['', ' ', 'А', 'а'.repeat(21), '<img>', '😀😀']) assert.equal(typeof validateNickname(name), 'string');
});
test('error translation never exposes database or network internals', () => {
  assert.match(lobbyError({message:'ROOM_FULL'}), /полна/);
  assert.match(lobbyError({message:'HOST_ONLY'}), /домаќинот/);
  assert.match(lobbyError({message:'NICKNAME_TAKEN'}), /прекар/);
  assert.equal(lobbyError({message:'private database internal exception'}).includes('private'), false);
});
