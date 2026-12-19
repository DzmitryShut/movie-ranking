// Чистая логика без DOM и сети: её покрывает logic.test.js.
(function (root) {
  const TOP_BILLED = 5;
  const MIN_VOTES = 5;
  const PEOPLE_LIMIT = 300;
  const DOCUMENTARY_GENRE = 99;
  const SELF_ROLE = /\b(self|himself|herself|themselves|archive footage)\b/i;
  // Buckets of data saved before likes: the first two become liked, the others not.
  const OLD_BUCKETS = ['top', 'good', 'ok', 'bad'];
  const LIKED_BUCKETS = new Set(['top', 'good']);

  function addPerson(people, person, seenInFilm) {
    if (seenInFilm.has(person.id)) return;
    seenInFilm.add(person.id);
    const existing = people.get(person.id);
    if (existing) {
      existing.count += 1;
    } else {
      people.set(person.id, {
        id: person.id,
        name: person.name,
        photo: person.profile_path || null,
        count: 1,
      });
    }
  }

  function rankPeople(people) {
    return [...people.values()]
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, PEOPLE_LIMIT);
  }

  // Режиссёры и актёры первого плана, отсортированные по числу известных фильмов.
  function aggregatePeople(creditsList) {
    const directors = new Map();
    const actors = new Map();
    for (const credits of creditsList) {
      const filmDirectors = new Set();
      for (const person of credits.crew || []) {
        if (person.job === 'Director') addPerson(directors, person, filmDirectors);
      }
      const filmActors = new Set();
      for (const person of credits.cast || []) {
        if (person.order < TOP_BILLED) addPerson(actors, person, filmActors);
      }
    }
    return { directors: rankPeople(directors), actors: rankPeople(actors) };
  }

  function isActingRole(film) {
    if (SELF_ROLE.test(film.character || '')) return false;
    return !(film.genre_ids || []).includes(DOCUMENTARY_GENRE);
  }

  // A director's films include the ones they only produced.
  const DIRECTOR_JOBS = new Set(['Director', 'Producer']);

  function sourceFilms(credits, role) {
    return role === 'director'
      ? (credits.crew || []).filter((film) => DIRECTOR_JOBS.has(film.job))
      : (credits.cast || []).filter(isActingRole);
  }

  function isDeckFilm(film, today) {
    if (film.adult || !film.release_date || film.release_date > today) return false;
    return (film.vote_count || 0) >= MIN_VOTES;
  }

  // Колода человека: ещё не отмеченные вышедшие фильмы, самые известные сверху.
  function buildDeck(credits, role, answers, today) {
    const deck = new Map();
    const directed = new Set((credits.crew || []).filter((film) => film.job === 'Director').map((film) => film.id));
    for (const film of sourceFilms(credits, role)) {
      if (answers[film.id] || deck.has(film.id) || !isDeckFilm(film, today)) continue;
      deck.set(film.id, {
        id: film.id,
        title: film.title,
        originalTitle: film.original_title,
        year: film.release_date.slice(0, 4),
        poster: film.poster_path || null,
        votes: film.vote_count,
        ...(role === 'director' && !directed.has(film.id) ? { producedOnly: true } : {}),
      });
    }
    return [...deck.values()].sort((a, b) => b.votes - a.votes);
  }

  // Только номера фильмов человека: столько хватает для счётчиков, и это мало места в localStorage.
  function personFilms(credits, role, today) {
    const films = sourceFilms(credits, role);
    return {
      all: [...new Set(films.map((film) => film.id))],
      deck: [...new Set(films.filter((film) => isDeckFilm(film, today)).map((film) => film.id))],
    };
  }

  // Отмечено считает и фильмы из колод других людей; осталось совпадает с колодой.
  function personProgress(films, answers) {
    return {
      marked: films.all.filter((id) => answers[id]).length,
      left: films.deck.filter((id) => !answers[id]).length,
    };
  }

  function seenFilms(answers) {
    return Object.entries(answers)
      .filter(([, answer]) => answer.status === 'seen')
      .map(([id, answer]) => ({ ...answer, id: Number(id) }))
      .sort((a, b) => (b.at || 0) - (a.at || 0));
  }

  // Seen films the user has not said they liked or not yet, oldest first.
  function unratedFilms(answers) {
    return seenFilms(answers).filter((film) => film.liked === undefined).reverse();
  }

  // Liked films that still need comparisons to get their place, oldest first.
  function pendingFilms(answers, ranking) {
    return seenFilms(answers)
      .filter((film) => film.liked === true && !ranking.includes(film.id))
      .reverse();
  }

  function migrateAnswer(answer) {
    if (answer.bucket === undefined) return answer;
    const { bucket, ...rest } = answer;
    if (rest.status !== 'seen' || rest.liked !== undefined) return rest;
    return { ...rest, liked: LIKED_BUCKETS.has(bucket) };
  }

  // Turns old buckets into likes and drops whatever edits to the answers made stale: only liked
  // films stay ranked, and an unfinished insertion survives only if its ranking is unchanged.
  function normalizeData(raw) {
    const answers = Object.fromEntries(
      Object.entries(raw.answers || {}).map(([id, answer]) => [id, migrateAnswer(answer)]),
    );
    const isLiked = (id) => Number.isInteger(id)
      && Boolean(answers[id])
      && answers[id].status === 'seen'
      && answers[id].liked === true;
    const ranking = [...new Set(Array.isArray(raw.ranking) ? raw.ranking : [])].filter(isLiked);
    const insertion = raw.insertion;
    const insertionIsValid = Boolean(insertion)
      && isLiked(insertion.filmId)
      && !ranking.includes(insertion.filmId)
      && insertion.size === ranking.length
      && Number.isInteger(insertion.low)
      && Number.isInteger(insertion.high)
      && insertion.low >= 0
      && insertion.low <= insertion.high
      && insertion.high <= ranking.length;
    return {
      answers,
      done: raw.done || {},
      ranking,
      insertion: insertionIsValid ? insertion : null,
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    };
  }

  // What a sync should do, given the revision each side holds and the one last agreed on.
  function decideSync({ localAt, remoteAt, syncedAt }) {
    if (remoteAt === null) return 'push';
    if (localAt === remoteAt) return 'none';
    const localChanged = localAt !== syncedAt;
    const remoteChanged = remoteAt !== syncedAt;
    if (localChanged && remoteChanged) return 'merge';
    if (remoteChanged) return 'pull';
    return localChanged ? 'push' : 'none';
  }

  function changedAt(answer) {
    return answer.changedAt || answer.at || 0;
  }

  // Both devices changed since the last sync: keep each film's latest answer and the newer
  // side's ranking. A liked film only the other side had ranked goes back to waiting for
  // comparisons, and a film removed on one side comes back: neither loses a user's marks.
  function mergeData(local, remote) {
    const answers = { ...remote.answers };
    for (const [id, answer] of Object.entries(local.answers)) {
      if (!answers[id] || changedAt(answer) >= changedAt(answers[id])) answers[id] = answer;
    }
    const newer = local.updatedAt >= remote.updatedAt ? local : remote;
    return normalizeData({
      answers,
      done: { ...remote.done, ...local.done },
      ranking: newer.ranking,
      insertion: null,
      updatedAt: Math.max(local.updatedAt, remote.updatedAt),
    });
  }

  // Binary insertion: each answer halves the range of places the new film can take.
  function startInsertion(filmId, size) {
    return { filmId, low: 0, high: size, size };
  }

  // The ranking index to compare against, or null once the place is known.
  function comparisonIndex(insertion) {
    if (insertion.low >= insertion.high) return null;
    return Math.floor((insertion.low + insertion.high) / 2);
  }

  function chooseInsertion(insertion, preferNewFilm) {
    const index = comparisonIndex(insertion);
    return preferNewFilm ? { ...insertion, high: index } : { ...insertion, low: index + 1 };
  }

  function finishInsertion(ranking, insertion) {
    const next = [...ranking];
    next.splice(insertion.low, 0, insertion.filmId);
    return next;
  }

  // The most comparisons this film can still need.
  function comparisonsLeft(insertion) {
    return Math.ceil(Math.log2(insertion.high - insertion.low + 1));
  }

  // The rating screen's sections: liked films by place, then the disliked ones by title.
  function ratingGroups(answers, ranking) {
    const seen = seenFilms(answers);
    const byId = new Map(seen.map((film) => [film.id, film]));
    const byTitle = (a, b) => String(a.title).localeCompare(String(b.title));
    return [
      {
        id: 'liked',
        label: 'Нравится',
        films: [
          ...ranking.map((id, index) => ({ ...byId.get(id), rank: index + 1 })),
          ...pendingFilms(answers, ranking),
        ],
      },
      { id: 'disliked', label: 'Не нравится', films: seen.filter((film) => film.liked === false).sort(byTitle) },
      { id: 'unrated', label: 'Не оценено', films: unratedFilms(answers) },
    ].filter((group) => group.films.length);
  }

  // A person's watched films by rating. Places stay those of the overall ranking.
  function personGroups(credits, role, answers, ranking) {
    const ids = new Set(sourceFilms(credits, role).map((film) => film.id));
    return ratingGroups(answers, ranking)
      .map((group) => ({ ...group, films: group.films.filter((film) => ids.has(film.id)) }))
      .filter((group) => group.films.length);
  }

  // Проверяет файл резервной копии перед тем, как заменить им сохранённые данные.
  function parseBackup(text) {
    const data = JSON.parse(text);
    const valid = data && typeof data === 'object'
      && data.answers && typeof data.answers === 'object' && !Array.isArray(data.answers)
      && Object.values(data.answers).every(
        (answer) => answer
          && (answer.status === 'seen' || answer.status === 'unseen')
          && (answer.bucket === undefined || OLD_BUCKETS.includes(answer.bucket))
          && (answer.liked === undefined || typeof answer.liked === 'boolean'),
      )
      && (data.ranking === undefined || Array.isArray(data.ranking));
    if (!valid) throw new Error('Это не резервная копия приложения');
    return normalizeData(data);
  }

  const api = {
    aggregatePeople,
    buildDeck,
    personFilms,
    personProgress,
    seenFilms,
    unratedFilms,
    pendingFilms,
    normalizeData,
    decideSync,
    mergeData,
    startInsertion,
    comparisonIndex,
    chooseInsertion,
    finishInsertion,
    comparisonsLeft,
    ratingGroups,
    personGroups,
    parseBackup,
  };
  root.MovieLogic = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
