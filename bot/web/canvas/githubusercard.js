const urlParams = new URLSearchParams(window.location.search);

const USERNAME =
    window.TARGET_USERNAME ||
    urlParams.get("user") ||
    urlParams.get("username") ||
    "PikaBotz"; 

const GITHUB_TOKEN =
    window.TARGET_TOKEN ||
    urlParams.get("token") ||
    "";

const API = "https://api.github.com";
const GRAPHQL = "https://api.github.com/graphql";

/* GitHub Language Primary Color Reference Palette */
const LANGUAGE_COLORS = {
    "JavaScript": "#f7df1e",
    "TypeScript": "#3178c6",
    "Python": "#3572a5",
    "Java": "#b07219",
    "C++": "#f34b7d",
    "C#": "#178600",
    "C": "#555555",
    "HTML": "#e34c26",
    "CSS": "#563d7c",
    "PHP": "#4f5d95",
    "Ruby": "#701516",
    "Go": "#00add8",
    "Rust": "#dea584",
    "Swift": "#f05138",
    "Kotlin": "#a97bff",
    "Dart": "#00b4ab",
    "Vue": "#41b883",
    "Shell": "#89e051"
};

const $ = id => document.getElementById(id);

function dateDMY(value){
    if(!value) return "—";
    const d = value instanceof Date ? value : new Date(value);
    if(Number.isNaN(d.getTime())) return "—";
    return [
        String(d.getDate()).padStart(2,"0"),
        String(d.getMonth()+1).padStart(2,"0"),
        d.getFullYear()
    ].join("-");
}

function escapeHTML(value){
    if(value === null || value === undefined) return "";
    return String(value)
        .replaceAll("&","&amp;")
        .replaceAll("<","&lt;")
        .replaceAll(">","&gt;")
        .replaceAll('"',"&quot;")
        .replaceAll("'","&#039;");
}

function authHeaders(){
    return {
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${GITHUB_TOKEN}`,
        "X-GitHub-Api-Version": "2026-03-10"
    };
}

/* Hash Username string into 0-360 HSL Hue Angle */
function hashToHue(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    return Math.abs(hash) % 360;
}

/* Dynamic Theme Generator Engine */
function applyDynamicUserTheme(username, repos) {
    const langCounts = {};
    repos.forEach(repo => {
        if (repo.language) {
            langCounts[repo.language] = (langCounts[repo.language] || 0) + 1;
        }
    });

    let topLanguage = null;
    let maxCount = 0;
    for (const [lang, count] of Object.entries(langCounts)) {
        if (count > maxCount) {
            maxCount = count;
            topLanguage = lang;
        }
    }

    const userHue = hashToHue(username);
    let primaryColor, secondaryColor;

    if (topLanguage && LANGUAGE_COLORS[topLanguage]) {
        primaryColor = LANGUAGE_COLORS[topLanguage];
        secondaryColor = `hsl(${(userHue + 120) % 360}, 85%, 60%)`;
    } else {
        primaryColor = `hsl(${userHue}, 85%, 60%)`;
        secondaryColor = `hsl(${(userHue + 60) % 360}, 85%, 65%)`;
    }

    document.documentElement.style.setProperty('--purple', primaryColor);
    document.documentElement.style.setProperty('--blue', secondaryColor);
    document.documentElement.style.setProperty('--border', `hsl(${userHue}, 35%, 22%)`);
}

async function githubREST(path){
    const response = await fetch(API + path, { headers: authHeaders() });
    if(!response.ok){
        const text = await response.text();
        throw new Error(`GitHub REST ${response.status}: ${text}`);
    }
    return response.json();
}

async function githubGraphQL(query, variables){
    const response = await fetch(GRAPHQL, {
        method:"POST",
        headers:{ ...authHeaders(), "Content-Type": "application/json" },
        body:JSON.stringify({ query, variables })
    });
    if(!response.ok){
        const text = await response.text();
        throw new Error(`GitHub GraphQL ${response.status}: ${text}`);
    }
    const json = await response.json();
    if(json.errors?.length){
        throw new Error(json.errors.map(x => x.message).join("\n"));
    }
    return json.data;
}

async function loadProfile(){
    const user = await githubREST(`/users/${encodeURIComponent(USERNAME)}`);
    $("avatar").src = user.avatar_url;
    $("username").textContent = `@${user.login}`;
    $("name").textContent = user.name || "";
    $("bio").textContent = user.bio || "No public bio available.";
    $("location").textContent = user.location || "—";
    $("company").textContent = user.company || "—";
    $("email").textContent = user.email || "—";
    $("blog").textContent = user.blog || "—";
    $("hireable").textContent = user.hireable === null ? "—" : user.hireable ? "Yes" : "No";
    $("repoCount").textContent = user.public_repos;
    $("gistCount").textContent = user.public_gists;
    $("followers").textContent = user.followers;
    $("following").textContent = user.following;
    $("userId").textContent = user.id;
    $("nodeId").textContent = user.node_id;
    $("accountType").textContent = user.type;
    $("viewType").textContent = user.user_view_type || "public";
    $("created").textContent = dateDMY(user.created_at);
    $("updated").textContent = dateDMY(user.updated_at);
    $("admin").textContent = user.site_admin ? "✅" : "❌"; // "Yes" : "No";
    $("joined").textContent = dateDMY(user.created_at);
    $("fetchDate").textContent = dateDMY(new Date());

    const created = new Date(user.created_at);
    const now = new Date();
    let years = now.getFullYear() - created.getFullYear();
    let months = now.getMonth() - created.getMonth();

    if(months < 0){
        years--;
        months += 12;
    }

    $("duration").textContent = `(${years} years, ${months} months)`;
    return user;
}

async function loadAllRepositories(){
    const all = [];
    let page = 1;
    while(true){
        const repos = await githubREST(
            `/users/${encodeURIComponent(USERNAME)}/repos?per_page=100&page=${page}&type=owner&sort=updated`
        );
        all.push(...repos);
        if(repos.length < 100) break;
        page++;
    }
    return all;
}

async function loadRepositories(){
    const repos = await loadAllRepositories();
    const totalStars = repos.reduce((sum,repo) => sum + Number(repo.stargazers_count || 0), 0);

    $("stars").textContent = `${totalStars}+`;
    $("achievementStars").textContent = totalStars.toLocaleString();
    $("repoTotal").textContent = `${repos.length} Public Repos`;

    const list = $("repoList");
    list.innerHTML = "";

    repos
        .sort((a,b) => b.stargazers_count - a.stargazers_count)
        .slice(0, 5) 
        .forEach(repo => {
            const div = document.createElement("div");
            div.className = "repo";
            div.innerHTML = `
                <img class="repo-avatar" src="${escapeHTML(repo.owner.avatar_url)}" alt="Owner avatar">
                <div>
                    <div class="repo-name">${escapeHTML(repo.name)}</div>
                    <div class="repo-desc">${escapeHTML(repo.description || "No description provided.")}</div>
                    <div class="repo-lang">● ${escapeHTML(repo.language || "Unknown")}</div>
                </div>
                <div class="repo-meta">
                    <div class="repo-stars">★ ${repo.stargazers_count}</div>
                    <div class="repo-forks">⑂ ${repo.forks_count}</div>
                    <div class="repo-date">Updated ${dateDMY(repo.updated_at)}</div>
                </div>
            `;
            list.appendChild(div);
        });

    return repos;
}

async function loadOrganizations(){
    const orgs = await githubREST(`/users/${encodeURIComponent(USERNAME)}/orgs?per_page=100`);
    $("orgs").textContent = orgs.length;
    return orgs;
}

async function loadPRCount(){
    const result = await githubREST(`/search/issues?q=author:${encodeURIComponent(USERNAME)}+is:pr&per_page=1`);
    $("prs").textContent = result.total_count;
    return result.total_count;
}

async function loadContributions() {
    const year = new Date().getFullYear();
    const from = `${year}-01-01T00:00:00Z`;
    const to = `${year}-12-31T23:59:59Z`;

    const query = `
        query($login: String!, $from: DateTime!, $to: DateTime!) {
            user(login: $login) {
                contributionsCollection(from: $from, to: $to) {
                    totalCommitContributions
                    totalIssueContributions
                    totalPullRequestContributions
                    totalPullRequestReviewContributions
                    contributionCalendar {
                        totalContributions
                        weeks {
                            contributionDays {
                                date
                                contributionCount
                                contributionLevel
                                color
                            }
                        }
                    }
                }
            }
        }
    `;

    const data = await githubGraphQL(query, { login: USERNAME, from, to });
    const collection = data.user.contributionsCollection;
    const calendar = collection.contributionCalendar;

    $("contributionYear").textContent = year;
    $("totalContributions").textContent = calendar.totalContributions.toLocaleString();
    $("commits").textContent = collection.totalCommitContributions;
    $("issues").textContent = collection.totalIssueContributions;
    $("pulls").textContent = collection.totalPullRequestContributions;
    $("reviews").textContent = collection.totalPullRequestReviewContributions;

    const calendarElement = $("calendar");
    calendarElement.innerHTML = "";

    const days = calendar.weeks.flatMap(week => week.contributionDays);

    days.forEach(day => {
        const cell = document.createElement("div");
        cell.className = "day";
        cell.dataset.level = levelNumber(day.contributionLevel);
        cell.title = `${dateDMY(day.date)} — ${day.contributionCount} contribution${day.contributionCount === 1 ? "" : "s"}`;

        if (day.color && day.contributionLevel !== "NONE") {
            cell.style.background = day.color;
        }
        calendarElement.appendChild(cell);
    });

    const months = $("months");
    months.innerHTML = "";
    const monthNames = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

    monthNames.forEach(month => {
        const span = document.createElement("span");
        span.textContent = month;
        months.appendChild(span);
    });
}

function levelNumber(level) {
    switch (level) {
        case "FIRST_QUARTILE": return 1;
        case "SECOND_QUARTILE": return 2;
        case "THIRD_QUARTILE": return 3;
        case "FOURTH_QUARTILE": return 4;
        default: return 0;
    }
}

async function loadActivity(){
    const events = await githubREST(`/users/${encodeURIComponent(USERNAME)}/events/public?per_page=100`);
    const daily = {};

    events.forEach(event => {
        const date = event.created_at.slice(0,10);
        daily[date] = (daily[date] || 0) + 1;
    });

    const chart = $("chart");
    chart.querySelectorAll(".bar").forEach(x => x.remove());

    const today = new Date();
    const values = [];

    for(let i=29;i>=0;i--){
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        const key = d.toISOString().slice(0,10);
        values.push({ date:key, count:daily[key] || 0 });
    }

    const max = Math.max(1, ...values.map(x => x.count));

    values.forEach(item => {
        const bar = document.createElement("div");
        bar.className = "bar";
        bar.style.height = `${Math.max(3, item.count / max * 80)}px`;
        bar.title = `${dateDMY(item.date)} — ${item.count} public events`;
        chart.insertBefore(bar, chart.querySelector(".chart-label"));
    });

    $("chartStart").textContent = dateDMY(values[0].date);
    $("chartEnd").textContent = dateDMY(values[values.length-1].date);
}

async function init(){
    if(!GITHUB_TOKEN || GITHUB_TOKEN === "PASTE_NEW_TOKEN_HERE"){
        throw new Error("Set GITHUB_TOKEN in the script first.");
    }

    await loadProfile();
    const [repos] = await Promise.all([
        loadRepositories(),
        loadOrganizations(),
        loadPRCount(),
        loadContributions(),
        loadActivity()
    ]);

    applyDynamicUserTheme(USERNAME, repos);

    $("achievementGists").textContent = $("gistCount").textContent;
    $("achievementFollowers").textContent = Number($("followers").textContent).toLocaleString();

    // Signal Puppeteer that API fetching & DOM updating are 100% complete!
    window.CARD_RENDERED = true; 
}

init().catch(error => {
    console.error(error);
    window.CARD_ERROR = true; // Signal error to Puppeteer if fetch fails
    $("error").innerHTML = `
        <div class="error">
GitHub API Error:

${escapeHTML(error.message)}

Check:
1. Username '${escapeHTML(USERNAME)}' exists on GitHub.
2. Your GITHUB_TOKEN is valid and not rate-limited.
        </div>
    `;
});
