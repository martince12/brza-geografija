import { Check, Clock3, Trophy, X } from 'lucide-react';
import type { GameSnapshot, Round } from './model';

export function OwnAnswers({ data, round }: { data: GameSnapshot; round: Round }) {
  const answers = data.answers.find(answer => answer.round_id === round.id)?.answers ?? {};
  const scored = round.scoring_status === 'completed';
  return <>
    <p className="validation-status" role="status"><Clock3 size={15} />{scored ? 'Проверката и бодувањето се завршени.' : data.validation?.stalled ? 'Проверката е одложена. Поените сè уште не се конечни.' : 'Одговорите се проверуваат. Играта продолжува.'}</p>
    <dl className="own-answers">{data.categories.map(category => {
      const result = scored ? data.results?.find(result => result.round_id === round.id && result.category_id === category.id) : undefined;
      return <div key={category.id}><dt>{category.name}</dt><dd>{answers[category.id]?.trim() || 'Без зачуван одговор'}
        {result && <span className={`answer-result ${result.valid ? 'valid' : 'invalid'}`}>{result.valid ? <Check size={14} /> : <X size={14} />}{result.valid ? 'Валиден' : 'Невалиден'}<strong>{result.points} поени</strong></span>}
      </dd></div>;
    })}</dl>
  </>;
}

export function FinalStandings({ data }: { data: GameSnapshot }) {
  const ready = data.room.status === 'completed' && data.validation?.final === true;
  const failed = data.validation?.stalled || data.validation?.state === 'failed';
  if (!ready) return <div className="validation-pending" role="status"><Clock3 size={21} /><div><strong>{failed ? 'Проверката е прекината' : data.validation?.state === 'delayed' ? 'Проверката е одложена' : 'Одговорите се проверуваат'}</strong><p>Проверени рунди: {data.validation?.completed ?? 0} / {data.room.rounds_count}. Поените сè уште не се конечни.</p>{failed && <p>Потребна е поправка на услугата за проверка. Засегнатите одговори не се означени како погрешни. Освежувањето нема да ја рестартира проверката.</p>}<p>Не мора да чекаш тука. Врати се на почетна и отвори ја играта од „Мои завршени игри“ во истиот прелистувач. Зачуваните одговори остануваат достапни.</p></div></div>;
  const standings = data.standings ?? [];
  const tied = standings.filter(player => player.rank === 1).length > 1;
  return <section className="final-standings" aria-labelledby="standings-title"><h2 id="standings-title"><Trophy size={21} />{tied ? 'Делено прво место!' : 'Конечен пласман'}</h2><ol>{standings.map((player,index) => <li key={index} className={player.is_me ? 'is-me' : undefined}><span className="standing-rank">{player.rank}</span><span className="standing-name">{player.nickname}{player.is_me && <small> (ти)</small>}</span><strong>{player.points}<small> поени</small></strong></li>)}</ol></section>;
}
