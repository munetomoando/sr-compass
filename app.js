/*
 * app.js — 画面遷移・設問進行・応答時間計測・送信（設計書 §10, §8.2）
 * 推定はクライアント側（estimate.js）で完結。バックエンドが落ちていても結果表示は成立する。
 */
(function () {
  "use strict";

  // ===== 設定 =====
  // 研修版：回答はどこにも送信・保存しない（送信処理は削除済み）。

  // ===== 状態 =====
  let DATA = null;        // questions.json
  let META = null;
  let SEQUENCE = [];      // 提示する設問の配列（練習→本番→…）
  let cursor = 0;
  let answers = [];       // { q_id, choice, response_ms }
  let questionShownAt = 0;
  let shownLeft = "A";    // 直前の設問で左に表示した側（記録用）
  let sessionId = "";
  let estResult = null;
  let demographics = { gender: null, grade: null };  // 任意・集計のみ
  // 追加設問（転勤の上乗せ額の二分法）。done=false なら結果に出さない。
  let extra = { done: false, scn: "A", hist: { A: [], B: [] } };

  const SCN = {
    A: { key:"single_no_plan",   title:"独身・当面は結婚の予定なし", desc:"30歳のあなた。独身で、当面は結婚の予定がありません。自分の暮らしを基準に、これから就く仕事を選んでください。正解はありません。率直に。" },
    B: { key:"married_one_child", title:"既婚・子ども1人（育児中）", desc:"30歳のあなた。結婚していて、小さな子どもが1人います。配偶者も正社員として働いています（共働き）。家庭との両立も考えながら、これから就く仕事を選んでください。正解はありません。率直に。" }
  };

  // ===== ユーティリティ =====
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function $(sel) { return document.querySelector(sel); }
  function show(id) {
    document.querySelectorAll(".screen").forEach(function (s) { s.classList.remove("active"); });
    $("#" + id).classList.add("active");
    window.scrollTo(0, 0);
  }

  function attrLine(attrId, level) {
    const def = META.attributes[attrId];
    return { label: def.label, value: def.levels[level] };
  }

  // ===== 初期化 =====
  function init() {
    fetch("questions.json")
      .then(function (r) { return r.json(); })
      .then(function (json) {
        DATA = json;
        META = json.meta;
        SEQUENCE = window.ValueCompassSequence.buildSequence(json.questions);
        bindIntro();
      })
      .catch(function (e) {
        $("#intro").innerHTML = '<p class="error">設問データの読み込みに失敗しました。ローカルでは簡易サーバ経由で開いてください（例: <code>python3 -m http.server</code>）。</p>';
        console.error(e);
      });
  }

  function bindIntro() {
    // 研修版：属性（性別・学年）画面は使わず、そのまま練習問題へ進む。
    $("#start-btn").addEventListener("click", function () {
      sessionId = uuid();
      cursor = 0;
      answers = [];
      renderQuestion();
      show("question");
    });
  }

  function bindDemographics() {
    $("#demo-next-btn").addEventListener("click", function () {
      var g = document.querySelector('input[name="gender"]:checked');
      demographics.gender = (g && g.value && g.value !== "回答しない") ? g.value : null;
      var gr = $("#demo-grade") ? $("#demo-grade").value : "";
      demographics.grade = gr || null;
      sessionId = uuid();
      cursor = 0;
      answers = [];
      renderQuestion();
      show("question");
    });
  }

  function bindTransition() {
    $("#begin-main-btn").addEventListener("click", function () {
      const firstScn = SEQUENCE.find(function(q){ return q.type==="main"; }).scenario;
      showScenarioIntro(firstScn);
    });
    $("#scn-begin-btn").addEventListener("click", function () { renderQuestion(); show("question"); });
    $("#switch-begin-btn").addEventListener("click", function () { renderQuestion(); show("question"); });
    $("#extra-no-btn").addEventListener("click", computeAndShowResult);
    $("#extra-yes-btn").addEventListener("click", function () {
      extra = { done: false, scn: "A", hist: { A: [], B: [] } };
      showExtraScenario("A");
    });
    $("#extra-begin-btn").addEventListener("click", function () { renderExtraQuestion(); show("question"); });
  }

  // ===== 追加設問：転勤を引き受けるのに必要な上乗せ額 =====
  function showExtraScenario(scn){
    extra.scn = scn;
    $("#extra-kicker").textContent = "追加の問い（" + (scn === "A" ? "1" : "2") + " / 2）";
    $("#extra-title").textContent = SCN[scn].title;
    $("#extra-desc").textContent = SCN[scn].desc;
    show("extra-scn");
  }

  function renderExtraQuestion(){
    const BI = window.ValueCompassBisect;
    const scn = extra.scn, x = BI.nextAmount(extra.hist[scn]);
    const doneCount = extra.hist.A.length + extra.hist.B.length;
    $("#progress-bar-fill").style.width = (doneCount / (BI.STEPS * 2) * 100) + "%";
    $("#q-badge").innerHTML = '<span class="badge">追加 ' + (doneCount + 1) + " / " + (BI.STEPS * 2) + "</span>"
      + '<p class="muted extra-note">' + SCN[scn].title + "のあなたで。年収と転勤以外の条件は同じです。</p>";
    $("#q-title").textContent = "どちらの求人で働きたいですか？";
    // ほかの条件は固定（両求人で同じ）
    const common = { hours: "少", remote: "不可", growth: "大", stability: "安定" };
    const jobs = {
      T: Object.assign({ income: String(BI.BASE + x), location: "あり" }, common),   // 転勤あり＋上乗せ
      N: Object.assign({ income: String(BI.BASE), location: "なし" }, common)        // 転勤なし
    };
    const sides = Math.random() < 0.5 ? ["T", "N"] : ["N", "T"];
    const order = META.attribute_order;
    function card(side, shownLabel){
      const job = jobs[side];
      const rows = order.map(function (attrId) {
        const def = META.attributes[attrId];
        const v = attrId === "income" ? "年収" + job.income + "万" : def.levels[job[attrId]];
        const same = !(attrId === "income" || attrId === "location");
        return '<li' + (same ? ' class="same"' : '') + '><span class="k">' + def.label + '</span><span class="v">' + v + "</span></li>";
      }).join("");
      return '<button class="job-card" data-choice="' + side + '"><h3>求人 ' + shownLabel + "</h3><ul>" + rows + "</ul>"
        + '<span class="choose">これで働く</span></button>';
    }
    $("#choices").innerHTML = card(sides[0], "A") + card(sides[1], "B");
    $("#choices").querySelectorAll(".job-card").forEach(function (btn) {
      btn.addEventListener("click", function () { onExtraChoose(btn.getAttribute("data-choice") === "T", btn); });
    });
    const content = $("#q-content");
    content.classList.remove("page-turn", "page-out");
    void content.offsetWidth;
    content.classList.add("page-turn");
  }

  function onExtraChoose(acceptTransfer, btn){
    const BI = window.ValueCompassBisect;
    extra.hist[extra.scn].push(acceptTransfer);
    $("#choices").querySelectorAll(".job-card").forEach(function (c) {
      c.style.pointerEvents = "none";
      if (c !== btn) c.classList.add("dimmed");
    });
    if (btn) btn.classList.add("chosen");
    const advance = function(){
      if (BI.nextAmount(extra.hist[extra.scn]) !== null) { renderExtraQuestion(); return; }
      if (extra.scn === "A") { showExtraScenario("B"); return; }
      extra.done = true;
      computeAndShowResult();
    };
    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) { advance(); return; }
    setTimeout(function () {
      const content = $("#q-content");
      content.classList.remove("page-turn");
      content.classList.add("page-out");
      setTimeout(advance, 240);
    }, 160);
  }
  function showScenarioIntro(scn){
    $("#scn-kicker").textContent = "1つ目の人生";
    $("#scn-title").textContent = SCN[scn].title;
    $("#scn-desc").textContent = SCN[scn].desc;
    show("scenario-intro");
  }
  function showScenarioSwitch(scn){
    $("#switch-title").textContent = SCN[scn].title;
    $("#switch-desc").textContent = SCN[scn].desc;
    show("scenario-switch");
  }

  // ===== 設問描画 =====
  function renderQuestion() {
    const q = SEQUENCE[cursor];
    const order = META.attribute_order;

    // 進捗（練習・支配は番号表示を工夫）
    const totalForBar = SEQUENCE.length;
    $("#progress-bar-fill").style.width = ((cursor) / totalForBar * 100) + "%";

    let badge = "";
    if (q.type === "practice") badge = '<span class="badge practice">練習（集計対象外）</span>';
    else if (q.type === "dominant") badge = ""; // 注意チェックは本番に紛れ込ませる（ラベルを出さない）
    else {
      // 本番の通し番号
      const mainNo = SEQUENCE.slice(0, cursor + 1).filter(function (x) { return x.type === "main"; }).length;
      const mainTotal = SEQUENCE.filter(function (x) { return x.type === "main"; }).length;
      badge = '<span class="badge">設問 ' + mainNo + " / " + mainTotal + "</span>";
    }
    $("#q-badge").innerHTML = badge;
    $("#q-title").textContent = q.type === "practice"
      ? "まずは練習です。どちらの求人で働きたいですか？"
      : "どちらの求人で働きたいですか？";

    // 研修版 v0.4：左右の位置による偏りを打ち消すため、提示ごとに左右をランダムに入れ替える。
    // 見出しは画面上の位置（左＝A、右＝B）で付け、記録する choice は設問データ上の A/B のまま。
    const sides = Math.random() < 0.5 ? ["A", "B"] : ["B", "A"];
    shownLeft = sides[0];
    function card(side, shownLabel) {
      const job = q[side];
      const rows = order.map(function (attrId) {
        const a = attrLine(attrId, job[attrId]);
        // v1.6：2つの求人で同じ条件の行は薄く表示して、読む量を減らす
        const same = q.A[attrId] === q.B[attrId];
        return '<li' + (same ? ' class="same"' : '') + '><span class="k">' + a.label + '</span><span class="v">' + a.value + "</span></li>";
      }).join("");
      return '<button class="job-card" data-choice="' + side + '">' +
        '<h3>求人 ' + shownLabel + "</h3><ul>" + rows + "</ul>" +
        '<span class="choose">これで働く</span></button>';
    }

    $("#choices").innerHTML = card(sides[0], "A") + card(sides[1], "B");
    $("#choices").querySelectorAll(".job-card").forEach(function (btn) {
      btn.addEventListener("click", function () { onChoose(btn.getAttribute("data-choice"), btn); });
    });

    // ページめくりアニメーションを毎回再生（同じ構図でも「進んだ」と分かるように）
    const content = $("#q-content");
    content.classList.remove("page-turn", "page-out");
    void content.offsetWidth; // reflow して再トリガ
    content.classList.add("page-turn");

    questionShownAt = performance.now();
  }

  function onChoose(choice, btn) {
    const q = SEQUENCE[cursor];
    const ms = Math.round(performance.now() - questionShownAt);
    answers.push({ q_id: q.id, choice: choice, response_ms: ms, scenario: q.scenario || null, shown_left: shownLeft });

    // 選択を即座に視覚フィードバック：選んだカードを強調し、両カードを操作不可に
    const cards = $("#choices").querySelectorAll(".job-card");
    cards.forEach(function (c) {
      c.style.pointerEvents = "none";
      if (c !== btn) c.classList.add("dimmed");
    });
    if (btn) btn.classList.add("chosen");

    cursor += 1;
    const advance = function () {
      if (cursor >= SEQUENCE.length) { show("extra-offer"); return; }
      if (q.type === "practice") { show("transition"); return; }
      const prev = SEQUENCE[cursor-1], next = SEQUENCE[cursor];
      if (prev && next && prev.type==="main" && next.type==="main" && prev.scenario!==next.scenario) {
        showScenarioSwitch(next.scenario); return;
      }
      renderQuestion();
    };

    // 反応を見せてから、ページをめくって次へ
    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) { advance(); return; }

    setTimeout(function () {
      const content = $("#q-content");
      content.classList.remove("page-turn");
      content.classList.add("page-out"); // めくれて消える
      setTimeout(advance, 240);
    }, 160);
  }

  // ===== 推定・結果 =====
  function computeAndShowResult() {
    $("#progress-bar-fill").style.width = "100%";
    const E = window.ValueCompassEstimate;
    const est2 = E.estimate2(DATA.questions, META, answers);
    const ex = E.extras(DATA.questions, META, answers, { beta: est2.beta_A, beta_B: est2.beta_B, importance: est2.importance_A, importance_rank: est2.importance_rank_A, mrs_manyen: est2.mrs_A_manyen });
    estResult = { est2: est2, extras: ex };
    buildReveal(est2, ex);
    if (!ex.quality.dominant_passed) $("#quality-note").style.display = "block";
    show("result");
  }

  // 年額の万円を「+120万円/年（月約10万円）」の形に。上限に達したら「以上」と表示する。
  function moneyText(v, clip){
    const capped = clip && Math.abs(v) >= clip;
    const monthly = Math.round(Math.abs(v) / 12);
    const sign = v >= 0 ? "+" : "−";
    const body = `${sign}${Math.abs(v)}万円${capped ? "以上" : ""}/年`;
    const sub = `（月約${monthly}万円${capped ? "以上" : ""}）`;
    return `<span class="val${v<0?" neg":""}">${body}<small>${sub}</small></span>`;
  }

  function mdBold(s){ return s.replace(/\*\*(.+?)\*\*/g,"<strong>$1</strong>"); }

  function buildReveal(est2, ex){
    const order = META.attribute_order;
    const label = ex.verbal.label;
    const radarLabels = { income:"年収", location:"勤務地", hours:"労働時間", remote:"在宅勤務", growth:"裁量・成長", stability:"安定性" };
    // v1.6：年収は設問内の差の幅が大きく、ほぼ必ず外周に張り付くので、レーダーは年収以外の5条件で描く。
    //   重視度は5条件の中の最大を1として正規化し直す（年収の重みは「お金に換算すると」で示す）。
    const nonIncome = order.filter(a=>a!=="income");
    const renorm = imp => { const mx=Math.max(...nonIncome.map(a=>imp[a]),1e-9); const o={}; nonIncome.forEach(a=>o[a]=imp[a]/mx); return o; };
    const impA = renorm(est2.importance_A), impB = renorm(est2.importance_B);
    const itemsA = nonIncome.map(a=>({ label: radarLabels[a], value: impA[a] }));
    const itemsB = nonIncome.map(a=>({ label: radarLabels[a], value: impB[a] }));
    const radarSVG = window.ValueCompassRadar.buildRadarSVG(itemsA);
    const overlaySVG = window.ValueCompassRadar.buildRadarOverlaySVG(itemsA, itemsB);

    const moneyRows = est2.importance_rank_A.filter(a=>a!=="income").slice(0,4).map(a=>{
      const v = est2.mrs_A_manyen[a];
      const valHtml = (v===null) ? `<span class="val neg">換算を省略</span>` : moneyText(v, est2.clip);
      return `<div class="money-item"><span class="label">${label[a]}</span>${valHtml}</div>`;
    }).join("");
    const incNote = (Object.values(est2.mrs_A_manyen).every(v=>v===null))
      ? `<p class="money-sub">年収をあまり重視しなかったため、金額換算は省略しました。</p>`
      : `<p class="money-sub">＝その条件のために、これだけの年収を諦めてもよいと考えた、という目安です。マイナスの値は、その条件をむしろ避けた（反対側の働き方を好んだ）ことを表します。20問の選択からの推定なので、±100万円程度の幅があります。細かい金額より、どの条件が大きいかに注目してください。</p>`;

    const dHi = ex.decisive.most_hesitated_qid, dLo = ex.decisive.fastest_qid;
    const qById = {}; DATA.questions.forEach(q=>qById[q.id]=q);
    const qDesc = q=>{ if(!q) return "";
      const f=j=>[
        `年収${j.income}`,
        j.location==="なし"?"転勤なし":"転勤あり",
        j.hours==="少"?"残業少":"残業多",
        j.remote==="可"?"在宅可":"出社",
        j.growth==="大"?"裁量大":"裁量小",
        j.stability==="安定"?"安定":"不安定"
      ].join("・");
      return `「${f(q.A)}」 vs 「${f(q.B)}」`;
    };

    const cards = [
      { title:"あなたの重視度コンパス（独身のあなた）",
        html:`<p class="lead">${answers.filter(ans=>{const q=qById[ans.q_id];return q&&q.scored;}).length}回の選択から、年収以外の5つの条件の重みを推定しました。外側ほど重視しています（年収の重みは、次の「お金に換算すると」で示します）。</p><div class="radar-wrap">${radarSVG}</div>` },
      { title:"お金に換算すると（独身のあなた）",
        html:`<p class="lead">独身の人生設定でのあなたの選択を、年収（30歳頃・額面）に換算しました。</p><div class="money">${moneyRows}</div>${incNote}` },
      { title:"決定的だった瞬間",
        html:`<div class="moment"><div class="m-tag">いちばん悩んだ選択</div><div class="m-body">${qDesc(qById[dHi])}</div></div><div class="moment fast"><div class="m-tag">迷わず選んだ選択</div><div class="m-body">${qDesc(qById[dLo])}</div></div>` },
      { title:"譲れない線、出せる線（独身のあなた）",
        html:`<div class="cols"><div class="box keep"><h4>譲りにくい条件</h4><ul>${ex.verbal.keep.map(s=>`<li>${s}</li>`).join("")}</ul></div><div class="box trade"><h4>交換に出しやすい条件</h4><ul>${ex.verbal.tradeable.map(s=>`<li>${s}</li>`).join("")}</ul></div></div><p class="money-sub" style="margin-top:14px">${mdBold(ex.verbal.text)}</p>` },
      { title:"いま行ったことの種明かし",
        html:`<div class="reveal-box">いま行ったのは<strong>離散選択実験（DCE）</strong>です。複数条件を同時に動かす二択を繰り返すことで、口で言う重視度ではなく<strong>実際の選択から</strong>重みを逆算しています。</div>` },
      { title:"2つの人生で変わるあなた",
        html:(function(){
          const lab = ex.verbal.label;
          const nonInc = order.filter(a=>a!=="income");
          // 金額（MRS）ベースの変化。年収換算が両シナリオで出せる属性のみ。
          const mrsMovers = nonInc.filter(a=>est2.delta_wtp_manyen[a]!==null)
            .sort((x,z)=>Math.abs(est2.delta_wtp_manyen[z])-Math.abs(est2.delta_wtp_manyen[x]));
          let moverText;
          // v1.6：20問からの推定では、価値観が変わらなくても大きな差が出やすい（シミュレーションで、
          //   変化のない人の5〜8割に「変わった」と表示されていた）。そこで重要度による分岐は削除し、
          //   金額の差が150万円以上のときだけ、断定せずに「高く／低く出た」と伝える。
          if (!mrsMovers.length){
            // 年収の重みが小さく、どちらかの人生で金額換算できない人は、比較そのものをしていない
            moverText = `年収をあまり重視しなかったため、2つの人生の比較（金額換算）は省略しました。`;
          } else if (Math.abs(est2.delta_wtp_manyen[mrsMovers[0]])>=150){
            const top = mrsMovers[0], d = est2.delta_wtp_manyen[top];
            const r = Math.round(Math.abs(d)/50)*50;
            moverText = `あなたの答えでは、子育て中の人生で<strong>${lab[top]}</strong>の価値が 年${r}万円ほど${d>=0?"高く":"低く"}出ました（月約${Math.round(r/12)}万円）。`
              + `ただし20問からの推定は誤差が大きく、価値観が変わらなくてもこのくらいの差が出ることがあります。確かな変化というより、振り返りのきっかけとしてご覧ください。`;
          } else {
            moverText = `2つの人生で、価値の重みづけにはっきりした差は出ませんでした。ただし20問の選択では小さな変化までは測りきれないので、「変わらない」と決まったわけではありません。`;
          }
          // v1.6：核は「2つの人生の両方で重視度が高い条件」。2つの重視度のうち小さいほうが大きい順に選ぶ。
          const bothImp = a => Math.min(impA[a], impB[a]);
          const core = nonInc.slice().sort((x,z)=>bothImp(z)-bothImp(x)).slice(0,2);
          const coreText = core.length ? core.map(a=>lab[a]).join("・") : "—";
          return `<p class="lead">独身のあなた（青）と、子育て中のあなた（赤）の重視度（年収以外の5条件）を重ねました。</p>`
            + `<div class="radar-wrap">${overlaySVG}</div>`
            + `<p class="money-sub">${moverText}</p>`
            + `<div class="box keep" style="margin-top:12px"><h4>どんな人生でも譲れない核</h4><p>${coreText}</p><p class="money-sub">2つの人生の両方で、重視度が高かった条件です。</p></div>`;
        })() }
    ];

    if (extra.done) {
      const BI = window.ValueCompassBisect;
      const ivA = BI.interval(extra.hist.A), ivB = BI.interval(extra.hist.B);
      const dA = BI.describe(ivA), dB = BI.describe(ivB);
      const cmp = BI.compare(ivA, ivB);
      // v1.6：2区間以上離れたときだけ差ありとし（bisect.js compare）、言い方も「あなたの答えでは」に弱める
      const cmpText = cmp > 0 ? "あなたの答えでは、子育て中のあなたのほうが、転勤を引き受けるのに<strong>より大きな上乗せ</strong>を必要としました。"
        : cmp < 0 ? "あなたの答えでは、独身のあなたのほうが、転勤を引き受けるのに<strong>より大きな上乗せ</strong>を必要としました。"
        : BI.index(ivA) === BI.index(ivB) ? "2つの人生で、必要な上乗せ額は<strong>同じ範囲</strong>でした。"
        : "2つの人生で、必要な上乗せ額に<strong>はっきりした差は出ませんでした</strong>（3問ずつの答えでは、隣り合う範囲の違いは答えの揺れでも生じるため、差とはみなしていません）。";
      const row = (who, d) => `<div class="bisect-row"><span class="who">${who}</span><span class="amt">${d.short}<small>${d.monthly}</small></span></div>`;
      cards.push({ title:"転勤の「値段」",
        html:`<p class="lead">年収600万円の「転勤なし」の仕事と比べて、「転勤あり」の仕事を引き受けるのに必要な上乗せ額です。</p>`
          + `<div class="money">${row("独身のあなた", dA)}${row("子育て中のあなた", dB)}</div>`
          + `<p class="money-sub">独身のあなたは、${dA.sentence}。子育て中のあなたは、${dB.sentence}。${cmpText}</p>`
          + `<p class="money-sub">これは研修の問い「全国転勤ありの正社員になってほしいと言われたら、月にいくら上乗せがあれば引き受けますか？」への、あなた自身の答えです。DISCOVERY 2 の金額（20問からの推定）とは測り方が違うため、数字が一致しないことがあります。</p>` });
    }
    cards.forEach((c,k)=>{ c.kicker = `DISCOVERY ${k+1} / ${cards.length}`; });

    let i=0;
    const cardEl=$("#reveal-card"), dotsEl=$("#reveal-dots"), nextEl=$("#reveal-next");
    dotsEl.innerHTML=cards.map(()=>'<span class="dot"></span>').join("");
    function renderCard(){
      const c=cards[i];
      cardEl.innerHTML=`<div class="kicker">${c.kicker}</div><h2>${c.title}</h2>${c.html}`;
      cardEl.classList.remove("turn"); void cardEl.offsetWidth; cardEl.classList.add("turn");
      Array.prototype.forEach.call(dotsEl.children,(d,k)=>d.classList.toggle("on",k===i));
      const poly=cardEl.querySelector("#dpoly"); if(poly) setTimeout(()=>poly.classList.add("show"),300);
      nextEl.textContent = i<cards.length-1 ? "次の発見へ →" : "終える";
    }
    // 研修版：回答を送信しないので、確認画面は使わず完了画面へ進む。
    nextEl.onclick=function(){ if(i<cards.length-1){ i++; renderCard(); } else { show("complete"); } };
    renderCard();
  }

  document.addEventListener("DOMContentLoaded", function () {
    init();
    bindTransition();
    bindDemographics();
  });
})();
