/* ==========================================================================
   analyze.js — what is this file, and what algorithm is it running?
   --------------------------------------------------------------------------
   Two separate jobs that share one pass over the text:

     1. Shape:  lines, functions, imports, exports, and which of the six I/O
                channels the file touches. This is what the DFD is built from.
     2. Guess:  which named algorithms the file appears to implement. Every hit
                carries the line numbers that caused it, so a wrong guess is
                one click away from being disproved instead of being taken on
                faith.

   The detector is deliberately a rule table, not a classifier. A rule is
   {id, name, group, any[], all[], near[], weight} — `any` gives a point each,
   `all` must every one appear, and `near` only counts when two of its patterns
   land within NEAR_LINES of each other (that is what separates a real binary
   search from a file that merely says "mid" somewhere).

   `near` is corroboration, not proof: by default a rule still needs an `any`
   hit. Rules whose *shape* is genuinely diagnostic — a doubly nested loop that
   swaps neighbours really is a bubble sort — opt out with nearOnly:true.
   ========================================================================== */

(function (FF) {
  'use strict';

  var NEAR_LINES = 12;   // "in the same loop", roughly
  var MIN_SCORE  = 2;    // one keyword is a coincidence; two is a signal

  /* ---------- shape ------------------------------------------------------ */

  var IMPORT = [
    /^\s*import\s+(?:[\w${},*\s]+?\s+from\s+)?['"]([^'"]+)['"]/,          // js/ts
    /^\s*export\s+(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s*['"]([^'"]+)['"]/, // js re-export
    /^\s*(?:const|let|var)\s+.*?=\s*require\s*\(\s*['"]([^'"]+)['"]/,      // node
    /^\s*from\s+([\w.]+)\s+import\b/,                                     // python
    /^\s*import\s+([\w.]+)/,                                              // python/java/go
    /^\s*#\s*include\s*[<"]([^>"]+)[>"]/,                                 // c/c++
    /^\s*using\s+([\w.]+)\s*;/,                                           // c#
    /^\s*use\s+([\w:]+)/,                                                 // rust/php
    /^\s*require(?:_relative)?\s+['"]([^'"]+)['"]/                        // ruby
  ];

  /* `from pkg import mod` is how one file in a package reaches a sibling, and the
     spec that carries that dependency is `pkg.mod` — not `pkg`, which in a normal
     Python 3 package is a folder with no __init__.py for the resolver to land on.
     Reading only the module half drew no arrow between two files that plainly
     reference each other, so record the imported names as specs of their own and
     let resolve() throw away the ones that are not files in the project.

     A leading dot is a relative package: one dot is the file's own folder, each
     extra dot climbs one more. `import *` names nothing to resolve. */
  function fromImports(lines, out) {
    function add(spec) { if (spec && out.indexOf(spec) < 0) out.push(spec); }
    for (var i = 0; i < lines.length; i++) {
      var m = /^\s*from\s+(\.*)([\w.]*)\s+import\s+(.+)$/.exec(lines[i]);
      if (!m) continue;
      var pre = m[1] ? (m[1].length === 1 ? './' : new Array(m[1].length).join('../')) : '';
      var mod = m[2] ? pre + m[2].replace(/\./g, '/') : pre;
      /* `..util` is a module the plain rule above cannot reach: it captures the
         dots as part of the name and then has no way to read them as a climb. */
      if (m[1] && m[2]) add(mod);
      var base = /\/$/.test(mod) ? mod : mod + '/';
      m[3].split(',').forEach(function (raw) {
        var name = raw.replace(/[()]/g, '').replace(/\s+as\s+[\w$]+/, '').trim();
        if (name && name !== '*') add(base + name);
      });
    }
  }

  var EXPORT = [
    /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var)\s+([\w$]+)/,
    /^\s*module\.exports\s*=\s*([\w$]+)?/,
    /^\s*exports\.([\w$]+)\s*=/,
    /^\s*(?:public|internal)\s+(?:static\s+)?(?:final\s+)?(?:abstract\s+)?class\s+(\w+)/,
    /^\s*pub\s+(?:fn|struct|enum|trait)\s+(\w+)/,
    /^\s*func\s+([A-Z]\w*)/,                 // Go exports by capital letter
    /^\s*__all__\s*=/
  ];

  /* The channels a DFD cares about. Order matters only for display. */
  var TOUCH = {
    user:   [/\binput\s*\(/, /\bprompt\s*\(/, /\bScanner\b/, /\bBufferedReader\b/,
             /\bcin\s*>>/, /\bscanf\s*\(/, /\breadline\b/i, /\bgets\b/,
             /\bConsole\.Read/, /\bstdin\b/, /\bargparse\b/, /\bprocess\.argv\b/,
             /\bcommander\b/, /\bclick\.(?:command|option)\b/, /\bsys\.argv\b/],
    ui:     [/\bdocument\.(?:getElementById|querySelector|createElement)\b/,
             /\baddEventListener\s*\(/, /\bReactDOM\b/, /\buseState\s*\(/,
             /\brender\s*\(\s*</, /\bsetState\s*\(/, /\btkinter\b/, /\bQtWidgets\b/,
             /\bStatelessWidget\b/, /\bStatefulWidget\b/, /\.innerHTML\b/,
             /\bJFrame\b/, /\bSwingUtilities\b/],
    file:   [/\bopen\s*\(\s*['"]/, /\bopen\s*\([^\n]{0,80}?,\s*['"][rwaxb+]/,
             /\bfs\.(?:readFile|writeFile|appendFile|createRead|createWrite)/,
             /\bFileReader\b/, /\bFileWriter\b/, /\bofstream\b/, /\bifstream\b/,
             /\bfopen\s*\(/, /\bFile\.(?:read|write|open|exists)/, /\bPath\b.*\bread_text\b/,
             /\bos\.(?:listdir|walk|remove)\b/, /\bpathlib\b/, /\bcsv\.(?:reader|writer)\b/,
             /\bjson\.(?:load|dump)\b/],
    /* `fetch` needs two rules because most of what precedes it means the opposite
       of a network call. A dot makes it a method (`store.fetch(who)`, `self.fetch()`)
       and a bare word before it makes it a definition (`def fetch(who)`) — both used
       to put an External API on the diagram for a file that never leaves the process.
       So a real call is one whose `fetch` follows punctuation or nothing at all, or
       else one of the few keywords a call can hang off. */
    net:    [/(?:^|[^.\w$\s])\s*fetch\s*\(/,
             /(?:^|[^.\w$])(?:await|return|yield|new|void)\s+fetch\s*\(/,
             /\baxios\b/, /\brequests\.(?:get|post|put|delete)\b/,
             /\bhttp\.(?:get|request|createServer)\b/, /\bHttpClient\b/, /\burllib\b/,
             /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bsocket\.(?:socket|connect|bind)\b/,
             /\bcurl_(?:init|exec)\b/, /\bokhttp\b/i, /\bgrpc\b/i],
    server: [/\bapp\.(?:get|post|put|delete|use|listen)\s*\(/, /\bexpress\s*\(/,
             /\brouter\.(?:get|post|put|delete)\b/, /\bFlask\s*\(/, /\bFastAPI\s*\(/,
             /@(?:app|router)\.(?:route|get|post)\b/, /@(?:Rest)?Controller\b/,
             /@(?:Get|Post|Put|Delete)Mapping\b/, /\bhttp\.HandleFunc\b/,
             /\bgin\.(?:Default|New)\b/, /\bServeHTTP\b/],
    db:     [/\bSELECT\s+[\s\S]{0,80}\bFROM\b/i, /\bINSERT\s+INTO\b/i, /\bUPDATE\s+\w+\s+SET\b/i,
             /\bDELETE\s+FROM\b/i, /\bCREATE\s+TABLE\b/i,
             /\bsqlite3\b/, /\bpsycopg2?\b/, /\bmysql\b/i, /\bmongoose\b/, /\bMongoClient\b/,
             /\bprisma\b/, /\bsequelize\b/i, /\bSQLAlchemy\b/, /\bcursor\.execute\b/,
             /\bJdbcTemplate\b/, /\bEntityManager\b/, /\bredis\b/i,
             /\blocalStorage\b/, /\bsessionStorage\b/, /\bIndexedDB\b/i],
    /* stdout is the answer the person asked for, not a diagnostic: a report
       script whose whole output is `print(...)` is talking to the User. Kept
       apart from `log` so the DFD can draw it as a result flow instead of
       filing it in a Log store — a CLI classified as logging looks like a
       program that produces nothing.

       stderr goes the other way, into `log` below: `console.error`,
       `System.err`, `eprintln!` are what a program says when nobody asked. */
    out:    [/\bprint!?\s*\(/, /\bprintln!?\s*\(/, /\bputs\b/,
             /\bconsole\.(?:log|info|debug|table|dir)\b/,
             /\bSystem\.out\.print/, /\bfmt\.Print/, /\bcout\s*<</,
             /\bConsole\.Write/, /\bstdout\b/i, /\becho\s+['"$]/],
    /* Real logging only — a named logger, a logging framework, or a write to
       something called *.log. `print` used to live here, which put a Log store
       on every script that prints. */
    log:    [/\blogging\.(?:info|debug|warning|error|critical|exception|basicConfig)\b/,
             /\blogger?\.(?:info|debug|warn|warning|error|critical|exception|trace)\b/i,
             /\bgetLogger\s*\(/, /\bLoggerFactory\b/, /\bwinston\b/i,
             /\blog4j\b/i, /\bslf4j\b/i, /\b(?:Rotating|Timed)?FileHandler\b/,
             /\bconsole\.(?:warn|error)\b/, /\bSystem\.err\.print/,
             /\beprintln!\s*\(/, /\bstderr\b/i, /['"][^'"\n]{0,120}\.log['"]/],
    test:   [/\b(?:describe|it|test)\s*\(\s*['"]/, /\bexpect\s*\(/, /\bassert\w*\s*[\s(]/,
             /\bunittest\b/, /\bpytest\b/, /@Test\b/, /\b#\[test\]/, /\bshould\b\.\w/],
    conc:   [/\basync\s+(?:def|function|fn)\b/, /\bawait\b/, /\bPromise\.(?:all|race)\b/,
             /\bthreading\.Thread\b/, /\bmultiprocessing\b/, /\bnew\s+Thread\b/,
             /\bExecutorService\b/, /\bgo\s+func\b/, /\bsync\.(?:Mutex|WaitGroup)\b/,
             /\bchan\s+\w/, /\basyncio\b/, /\bWorker\s*\(/, /\btokio\b/, /\bmutex\b/i]
  };

  /* ---------- the rule table -------------------------------------------- */
  /* Grouped so the UI can show "Sorting: quick sort, merge sort" rather than a
     flat list of nine badges. */

  var RULES = [
    /* --- sorting ------------------------------------------------------- */
    { id:'bubble', name:'Bubble sort', group:'Sorting', weight:3, nearOnly:true,
      any:[/\bbubble_?sort\b/i],
      near:[/\bfor\b[\s\S]{0,40}\bfor\b/, /\bswap\b|\[\s*j\s*\+\s*1\s*\]\s*=|,\s*\w+\[\s*j\s*\+\s*1\s*\]\s*=/],
      hint:'adjacent compare-and-swap in a doubly nested loop' },
    { id:'selection', name:'Selection sort', group:'Sorting', weight:3, nearOnly:true,
      any:[/\bselection_?sort\b/i],
      near:[/\b(?:min|max)_?(?:idx|index|pos|i)\s*=/i, /\bswap\b|=\s*\w+\[\s*(?:min|max)/i],
      hint:'scan for the minimum, then swap it into place' },
    { id:'insertion', name:'Insertion sort', group:'Sorting', weight:3, nearOnly:true,
      any:[/\binsertion_?sort\b/i],
      near:[/\bkey\s*=\s*\w+\[|\bcurrent\s*=\s*\w+\[/i, /\bwhile\b[\s\S]{0,60}\bj\s*>=?\s*0/],
      hint:'shift larger elements right, drop the key into the hole' },
    { id:'merge', name:'Merge sort', group:'Sorting', weight:3, nearOnly:true,
      any:[/\bmerge_?sort\b/i],
      near:[/\bmid\s*=|\bmiddle\s*=/i, /\bmerge\s*\(/i],
      hint:'split at the midpoint, sort halves, merge them' },
    { id:'quick', name:'Quick sort', group:'Sorting', weight:3,
      any:[/\bquick_?sort\b/i, /\bpartition\s*\(/],
      near:[/\bpivot\b/i, /\bpartition\b/i],
      hint:'partition around a pivot, recurse on both sides' },
    { id:'heapsort', name:'Heap sort', group:'Sorting', weight:3,
      any:[/\bheap_?sort\b/i, /\bheapify\b/i, /\bsift_?(?:down|up)\b/i],
      hint:'build a heap, then repeatedly extract the root' },
    { id:'counting', name:'Counting / bucket sort', group:'Sorting', weight:3,
      any:[/\bcounting_?sort\b/i, /\bbucket_?sort\b/i],
      near:[/\bcount\s*\[|\bbuckets?\s*\[/i, /\+\+|\+=\s*1/],
      hint:'tally values into buckets, then read the buckets back out' },
    { id:'radix', name:'Radix sort', group:'Sorting', weight:3,
      any:[/\bradix_?sort\b/i],
      near:[/\bexp\b|\bdigit\b|\/\/\s*10|%\s*10/, /\bcount\s*\[/],
      hint:'sort digit by digit, least significant first' },
    { id:'libsort', name:'Library sort', group:'Sorting', weight:2,
      any:[/\.sort\s*\(/, /\bsorted\s*\(/, /\bsort_by\b/, /\bArrays\.sort\b/,
           /\bCollections\.sort\b/, /\bstd::sort\b/, /\bsort\.(?:Slice|Ints|Strings)\b/],
      hint:'delegates ordering to the standard library' },

    /* --- searching ------------------------------------------------------ */
    { id:'binsearch', name:'Binary search', group:'Searching', weight:3, nearOnly:true,
      any:[/\bbinary_?search\b/i, /\bbisect\b/, /\bArrays\.binarySearch\b/,
           /\blower_bound\b|\bupper_bound\b/],
      near:[/\b(?:mid|middle)\s*=/i, /\b(?:lo|low|hi|high)\b\s*[-+=<>]/i],
      hint:'halve a sorted range until the target is found' },
    { id:'linsearch', name:'Linear search', group:'Searching', weight:2,
      any:[/\blinear_?search\b/i, /\bindexOf\s*\(/, /\bfind\s*\(/, /\.includes\s*\(/,
           /\bin\s+\w+\s*:?\s*$/],
      all:[/\b(?:for|while|foreach)\b/],
      hint:'walk every element until a match turns up' },
    { id:'hashlookup', name:'Hash-map lookup', group:'Searching', weight:2,
      any:[/\bnew\s+(?:Hash)?Map\b/, /\bdict\s*\(/, /\bdefaultdict\b/, /\{\s*\}\s*;?\s*$/,
           /\bHashMap\b/, /\bunordered_map\b/, /\bmake\s*\(\s*map\[/, /\bnew\s+Set\b/,
           /\bset\s*\(\s*\)/, /\bcounter\b/i],
      near:[/\[[^\]]+\]\s*=|\.set\s*\(|\.put\s*\(/, /\bin\b|\.has\s*\(|\.get\s*\(|containsKey/],
      hint:'keyed container used for O(1) membership or counting' },
    { id:'bfs', name:'Breadth-first search', group:'Graph & tree', weight:3, nearOnly:true,
      any:[/\bbfs\b/i, /\bbreadth_?first\b/i],
      near:[/\bqueue\b|\bdeque\b|\bshift\s*\(\)|\bpopleft\b/i, /\bvisited\b|\bseen\b/i],
      hint:'frontier queue expanded level by level' },
    { id:'dfs', name:'Depth-first search', group:'Graph & tree', weight:3, nearOnly:true,
      any:[/\bdfs\b/i, /\bdepth_?first\b/i],
      near:[/\bstack\b|\.pop\s*\(\s*\)/i, /\bvisited\b|\bseen\b/i],
      hint:'follow one path to its end, then back up' },
    { id:'dijkstra', name:"Dijkstra's shortest path", group:'Graph & tree', weight:4,
      any:[/\bdijkstra\b/i],
      near:[/\bheapq\b|\bPriorityQueue\b|\bpriority_?queue\b/i, /\bdist\w*\b/i],
      hint:'priority queue over tentative distances' },
    { id:'astar', name:'A* search', group:'Graph & tree', weight:4,
      any:[/\ba_?star\b/i, /\bheuristic\b/i],
      near:[/\bopen_?(?:set|list)\b/i, /\bg_?score\b|\bf_?score\b/i],
      hint:'cost-so-far plus a heuristic estimate' },
    { id:'bellman', name:'Bellman-Ford / Floyd-Warshall', group:'Graph & tree', weight:4,
      any:[/\bbellman_?ford\b/i, /\bfloyd_?warshall\b/i],
      hint:'relax every edge repeatedly' },

    /* --- graph & tree structure ----------------------------------------- */
    { id:'adjacency', name:'Graph representation', group:'Graph & tree', weight:2,
      any:[/\badj(?:acency)?(?:_?(?:list|matrix))?\b/i, /\bneighbou?rs?\b/i,
           /\bedges?\b\s*[=\[:]/i, /\bgraph\s*[=\[:]/i],
      hint:'adjacency list or matrix holding the edges' },
    { id:'toposort', name:'Topological sort', group:'Graph & tree', weight:4, nearOnly:true,
      any:[/\btopo(?:logical)?_?sort\b/i, /\bkahn\b/i],
      near:[/\bin_?degree\b/i, /\bqueue\b|\bstack\b/i],
      hint:'order nodes so every edge points forward' },
    { id:'unionfind', name:'Union-find', group:'Graph & tree', weight:4, nearOnly:true,
      any:[/\bunion_?find\b/i, /\bdisjoint_?set\b/i],
      near:[/\bfind\s*\(/, /\bunion\s*\(|\brank\b|\bparent\b/i],
      hint:'disjoint sets with find + union' },
    { id:'mst', name:'Minimum spanning tree', group:'Graph & tree', weight:4,
      any:[/\bkruskal\b/i, /\bprims?_?(?:algorithm|mst)\b/i, /\bminimum_?spanning\b/i],
      hint:'cheapest edge set that keeps the graph connected' },
    { id:'traversal', name:'Tree traversal', group:'Graph & tree', weight:3,
      any:[/\b(?:in|pre|post)_?order\b/i, /\blevel_?order\b/i],
      near:[/\bleft\b/, /\bright\b/],
      hint:'in/pre/post-order walk of a binary tree' },
    { id:'bst', name:'Binary search tree', group:'Graph & tree', weight:3, nearOnly:true,
      any:[/\bbst\b/i, /\bbinary_?(?:search_?)?tree\b/i, /\bTreeNode\b/],
      near:[/\bnode\.left\b|\.left\s*=/, /\bnode\.right\b|\.right\s*=/],
      hint:'ordered tree with left/right children' },
    { id:'trie', name:'Trie / prefix tree', group:'Graph & tree', weight:4, nearOnly:true,
      any:[/\btrie\b/i, /\bprefix_?tree\b/i],
      near:[/\bchildren\b/i, /\bis_?(?:end|word|leaf)\b/i],
      hint:'character-indexed children per node' },
    { id:'heapds', name:'Heap / priority queue', group:'Graph & tree', weight:2,
      any:[/\bheapq\b/, /\bPriorityQueue\b/, /\bpriority_?queue\b/i, /\bBinaryHeap\b/,
           /\bpush_?heap\b/i],
      hint:'always-smallest-first container' },

    /* --- dynamic programming -------------------------------------------- */
    { id:'memo', name:'Memoised recursion', group:'Dynamic programming', weight:3,
      any:[/\bmemo\w*\b/i, /\blru_cache\b/, /@cache\b/, /\bcache\s*\[/],
      near:[/\bin\s+memo\b|\bmemo\s*\[|\bcache\s*\[/i, /\breturn\b/],
      hint:'results cached so each subproblem is solved once' },
    { id:'tabulation', name:'DP table (tabulation)', group:'Dynamic programming', weight:3,
      any:[/\bdp\s*\[/, /\btable\s*\[/i, /\bdp\s*=\s*\[/],
      near:[/\bdp\s*\[[^\]]*\]\s*=|\btable\s*\[[^\]]*\]\s*=/i, /\bfor\b/],
      hint:'bottom-up table filled in dependency order' },
    { id:'knapsack', name:'Knapsack', group:'Dynamic programming', weight:4,
      any:[/\bknapsack\b/i],
      hint:'maximise value under a weight budget' },
    { id:'lcs', name:'Longest common subsequence', group:'Dynamic programming', weight:4,
      any:[/\blcs\b/i, /\blongest_?common_?sub/i],
      hint:'two-dimensional DP over two sequences' },
    { id:'editdist', name:'Edit distance', group:'Dynamic programming', weight:4,
      any:[/\bedit_?distance\b/i, /\blevenshtein\b/i],
      hint:'insert/delete/replace cost between two strings' },
    { id:'fib', name:'Fibonacci', group:'Dynamic programming', weight:2,
      any:[/\bfib\w*\b/i],
      hint:'each term is the sum of the previous two' },
    { id:'lis', name:'Longest increasing subsequence', group:'Dynamic programming', weight:4,
      any:[/\blis\b/, /\blongest_?increasing\b/i],
      hint:'best strictly-rising run through a sequence' },

    /* --- maths ---------------------------------------------------------- */
    { id:'gcd', name:'GCD (Euclid)', group:'Mathematics', weight:3,
      any:[/\bgcd\b/i, /\bhcf\b/i, /\beuclid\w*\b/i, /\blcm\b/i],
      hint:'repeated remainder until it reaches zero' },
    { id:'sieve', name:'Sieve of Eratosthenes', group:'Mathematics', weight:4,
      any:[/\bsieve\b/i, /\beratosthenes\b/i],
      hint:'strike out multiples to leave the primes' },
    { id:'prime', name:'Primality test', group:'Mathematics', weight:3,
      any:[/\bis_?prime\b/i, /\bprimes?\b/i],
      near:[/%\s*\w+\s*==\s*0/, /\bsqrt\b|\*\s*\w+\s*<=|\bi\s*\*\s*i\b/i],
      hint:'trial division up to the square root' },
    { id:'factorial', name:'Factorial', group:'Mathematics', weight:2,
      any:[/\bfactorial\b/i, /\bfact\s*\(/i],
      hint:'n times the factorial of n-1' },
    { id:'fastpow', name:'Fast exponentiation', group:'Mathematics', weight:4,
      any:[/\b(?:fast_?pow(?:er)?|pow_?mod|mod_?pow|bin_?pow|power_?mod|exp_?by_?squaring)\b/i],
      near:[/%\s*2\b|>>\s*1\b|&\s*1\b/, /\bwhile\b|\breturn\b/],
      hint:'square-and-multiply by the exponent bits' },
    { id:'matrix', name:'Matrix operations', group:'Mathematics', weight:3,
      any:[/\bmatrix\b/i, /\bmat_?mul\b/i, /\btranspose\b/i, /\bdeterminant\b/i,
           /\bnumpy\b/, /\bnp\.(?:dot|array|matmul)\b/],
      near:[/\[\s*i\s*\]\s*\[\s*j\s*\]|\[i\]\[j\]/, /\bfor\b/],
      hint:'two-dimensional numeric grid arithmetic' },
    { id:'stats', name:'Statistics', group:'Mathematics', weight:2,
      any:[/\bmean\b|\baverage\b/i, /\bmedian\b/i, /\bstd_?dev\b|\bvariance\b/i,
           /\bstatistics\.\w+/],
      hint:'summary figures over a collection' },
    { id:'random', name:'Randomisation', group:'Mathematics', weight:2,
      any:[/\bMath\.random\b/, /\brandom\.(?:random|randint|choice|shuffle|sample)\b/,
           /\bnew\s+Random\b/, /\brand\s*\(/, /\bshuffle\b/i],
      hint:'draws or permutes at random' },
    { id:'basemath', name:'Base / bit manipulation', group:'Mathematics', weight:3,
      any:[/\btoString\s*\(\s*2\s*\)/, /\bbin\s*\(/, /\bhex\s*\(/, /\bbitCount\b/i,
           /\bpopcount\b/i, /<<\s*\d|>>\s*\d|\b&\s*1\b|\^=/],
      hint:'works on the individual bits or another radix' },

    /* --- strings -------------------------------------------------------- */
    { id:'palindrome', name:'Palindrome check', group:'Strings', weight:3,
      any:[/\bpalindrome\b/i],
      hint:'reads the same in both directions' },
    { id:'anagram', name:'Anagram check', group:'Strings', weight:3,
      any:[/\banagram\b/i],
      hint:'same letters, different order' },
    { id:'kmp', name:'Pattern matching (KMP / Rabin-Karp)', group:'Strings', weight:4,
      any:[/\bkmp\b/i, /\bfailure_?(?:function|table)\b/i, /\brabin_?karp\b/i,
           /\bboyer_?moore\b/i, /\blps\b/],
      hint:'sub-linear substring search with a precomputed table' },
    { id:'regex', name:'Regular expressions', group:'Strings', weight:2,
      any:[/\bre\.(?:match|search|findall|sub|compile)\b/, /\bPattern\.compile\b/,
           /\.match\s*\(\s*\//, /\.replace\s*\(\s*\//, /\bregex\b/i, /\bRegExp\b/],
      hint:'pattern-driven text matching' },
    { id:'tokenize', name:'Tokenising / parsing', group:'Strings', weight:2,
      any:[/\bsplit\s*\(/, /\btokeni[sz]e\b/i, /\bStringTokenizer\b/, /\bparse\w*\s*\(/i,
           /\blexer?\b/i, /\bstrtok\b/],
      hint:'breaks text into pieces the code then walks' },
    { id:'encode', name:'Encoding / hashing', group:'Strings', weight:3,
      any:[/\bbase64\b/i, /\bmd5\b/i, /\bsha_?(?:1|256|512)\b/i, /\bhashlib\b/,
           /\bencrypt\b|\bdecrypt\b/i, /\bcaesar\b/i, /\bcipher\b/i,
           /\bJSON\.(?:stringify|parse)\b/, /\bhashCode\b/],
      hint:'converts data to another representation' },
    { id:'reverse', name:'Reversal / two pointers', group:'Strings', weight:2,
      any:[/\breverse\b/i, /\btwo_?pointers?\b/i],
      near:[/\b(?:left|lo|i)\s*\+\+|\+=\s*1/, /\b(?:right|hi|j)\s*--|-=\s*1/],
      hint:'walk in from both ends at once' },
    { id:'sliding', name:'Sliding window', group:'Strings', weight:4,
      any:[/\bsliding_?window\b/i, /\bwindow_?(?:start|end|size)\b/i],
      hint:'a moving range whose ends advance independently' },

    /* --- generic control shape ------------------------------------------ */
    { id:'recursion', name:'Recursion', group:'Technique', weight:2,
      selfCall:true,
      hint:'the function calls itself' },
    { id:'backtrack', name:'Backtracking', group:'Technique', weight:4,
      any:[/\bbacktrack\w*\b/i, /\bpermut\w*\b/i, /\bn_?queens\b/i, /\bsudoku\b/i,
           /\bsubsets?\b/i, /\bcombinations?\b/i],
      hint:'try, recurse, undo the move' },
    { id:'greedy', name:'Greedy choice', group:'Technique', weight:3,
      any:[/\bgreedy\b/i],
      hint:'take the locally best option each step' },
    { id:'divide', name:'Divide and conquer', group:'Technique', weight:3,
      any:[/\bdivide_?(?:and_?)?conquer\b/i],
      hint:'split, solve independently, combine' },
    { id:'validate', name:'Validation', group:'Technique', weight:2,
      any:[/\bvalidate\w*\b/i, /\bis_?valid\b/i, /\bsanit(?:ize|ise)\w*\b/i,
           /\bthrow\s+new\s+\w*(?:Validation|Argument|Illegal)/],
      hint:'rejects input that fails a rule' },
    { id:'statemachine', name:'State machine', group:'Technique', weight:3,
      any:[/\bstate_?machine\b/i, /\btransitions?\b\s*[=\[:]/i, /\bcurrent_?state\b/i],
      hint:'a current state plus a transition table' },
    { id:'cachelayer', name:'Caching layer', group:'Technique', weight:2,
      any:[/\bcache\b/i, /\bttl\b/i, /\bevict\w*\b/i, /\bLRU\b/],
      hint:'keeps computed results for reuse' },
    { id:'pagination', name:'Pagination / chunking', group:'Technique', weight:2,
      any:[/\bpaginat\w*\b/i, /\boffset\b[\s\S]{0,20}\blimit\b/i, /\bchunk\w*\b/i,
           /\bbatch\w*\b/i, /\bpage_?size\b/i],
      hint:'processes a big list a slice at a time' }
  ];

  /* Every I/O channel also earns a plain-language "this file's job" label. */
  var TOUCH_LABEL = {
    user:'Reads user input', out:'Prints results', ui:'Draws a user interface',
    file:'Reads or writes files', net:'Calls a network service',
    server:'Serves HTTP routes', db:'Talks to a data store',
    log:'Writes log output', test:'Contains tests', conc:'Runs work concurrently'
  };

  var TOUCH_GROUP = {
    user:'Input / output', out:'Input / output', ui:'Input / output',
    file:'Input / output', net:'Input / output', server:'Input / output',
    db:'Input / output', log:'Input / output', test:'Input / output',
    conc:'Technique'
  };

  /* ---------- helpers ---------------------------------------------------- */

  /* Line numbers (1-based) where a pattern hits. Capped: the first three
     matches are evidence, the next thousand are noise. */
  function hits(lines, re, cap) {
    var out = [];
    for (var i = 0; i < lines.length && out.length < (cap || 3); i++) {
      re.lastIndex = 0;
      if (re.test(lines[i])) out.push(i + 1);
    }
    return out;
  }

  function anyHit(lines, list) {
    for (var i = 0; i < list.length; i++) {
      var h = hits(lines, list[i], 1);
      if (h.length) return h[0];
    }
    return 0;
  }

  var INDENT_LANG = { python: 1, ruby: 1, elixir: 1, coffeescript: 1 };

  function indentOf(s) {
    var m = /^[ \t]*/.exec(s)[0];
    return m.replace(/\t/g, '    ').length;
  }

  /* Where a function's body ends, as a 0-based exclusive line bound. The parser's
     function list is flat and carries no end line, and "scan to end of file" is
     not a body: it turns every ordinary "define it, then call it" into recursion.
     Braces are counted on the *stripped* text, so a `}` inside a string can't
     close a block early. */
  function bodyEnd(codeLines, start, lang) {
    var i = start - 1;
    if (i < 0 || i >= codeLines.length) return codeLines.length;

    if (INDENT_LANG[lang]) {
      var base = indentOf(codeLines[i]);
      for (var j = i + 1; j < codeLines.length; j++) {
        if (!codeLines[j].trim()) continue;
        if (indentOf(codeLines[j]) <= base) return j;
      }
      return codeLines.length;
    }

    var d = 0, opened = false;
    for (var k = i; k < codeLines.length; k++) {
      var line = codeLines[k];
      for (var c = 0; c < line.length; c++) {
        var ch = line.charAt(c);
        if (ch === '{') { d++; opened = true; }
        else if (ch === '}') { d--; if (opened && d <= 0) return k + 1; }
      }
    }
    return codeLines.length;
  }

  /* A rule's weight is the score a name match earns it, so MIN_SCORE only ever
     filters the weakest corroborating evidence, never a real hit.

     `lines` is what the rules are tested against — comment-free — and `show` is
     what the evidence quotes, so the panel prints the line as the file has it,
     trailing comment and all. */
  function score(rule, lines, joined, selfCalls, show) {
    var ev = [], pts = 0, n = 0;
    show = show || lines;

    if (rule.selfCall) {
      if (!selfCalls.length) return null;
      selfCalls.slice(0, 3).forEach(function (s) {
        ev.push({ line: s.line, why: s.name + '() calls itself' });
      });
      return { points: rule.weight, evidence: ev };
    }

    if (rule.all) {
      for (var a = 0; a < rule.all.length; a++) {
        if (!rule.all[a].test(joined)) return null;
      }
    }

    (rule.any || []).forEach(function (re) {
      hits(lines, re, 2).forEach(function (ln) {
        n++;
        ev.push({ line: ln, why: trim(show[ln - 1]) });
      });
    });
    if (n) pts = rule.weight + (n - 1);

    /* `near` is the part that stops a stray identifier from being a diagnosis:
       two different halves of the idea have to appear close together. It is
       corroboration by default — without an `any` hit a rule fails unless it
       declared its shape diagnostic on its own, and even then it scores below
       the same rule found by name. */
    if (rule.near) {
      var a1 = hits(lines, rule.near[0], 40), a2 = hits(lines, rule.near[1], 40);
      var best = null;
      a1.forEach(function (x) {
        a2.forEach(function (y) {
          if (Math.abs(x - y) <= NEAR_LINES && (!best || Math.abs(x - y) < best.gap)) {
            best = { gap: Math.abs(x - y), a: x, b: y };
          }
        });
      });
      if (best && (n || rule.nearOnly)) {
        pts += n ? 2 : rule.weight - 1;
        ev.push({ line: best.a, why: trim(show[best.a - 1]) });
        if (best.b !== best.a) ev.push({ line: best.b, why: trim(show[best.b - 1]) });
      }
    }

    if (!pts) return null;
    return { points: pts, evidence: dedupe(ev).slice(0, 4) };
  }

  function trim(s) {
    s = (s || '').replace(/\s+/g, ' ').trim();
    return s.length > 90 ? s.slice(0, 89) + '…' : s;
  }

  function dedupe(ev) {
    var seen = {}, out = [];
    ev.forEach(function (e) { if (!seen[e.line]) { seen[e.line] = 1; out.push(e); } });
    out.sort(function (a, b) { return a.line - b.line; });
    return out;
  }

  /* ---------- one file --------------------------------------------------- */

  FF.analyzeFile = function (file) {
    var info = {
      path: file.path, lang: file.lang, lines: 0, code: 0, blank: 0, comment: 0,
      functions: [], imports: [], exports: [], touches: {}, algos: [], ml: null,
      flowable: false, error: ''
    };
    if (file.skip || !file.text) { info.error = file.skip || 'empty'; return info; }

    var tr = FF.srcTraits(file.lang);
    var raw = file.text;
    var lines = raw.split('\n');
    info.lines = lines.length;

    /* Three views of the same file, all line-aligned with each other:

         lines      what the file says, for anything shown to a human
         codeLines  comments and string bodies gone — the structure questions
         bareLines  comments gone, string literals intact — the *evidence* ones

       bareLines is what every identifier rule matches against. A commented-out
       `print(x)` is not output and a `SELECT` in a docstring is not a query, but
       `open("audit.log")` and a real SQL string are, and those live inside
       quotes — so neither the raw text nor the stripped code is the right thing
       to test. */
    var st = tr ? FF._strip(raw, tr) : { code: raw, bare: raw };
    var codeLines = st.code.split('\n');
    var bareLines = st.bare.split('\n');

    var lineMark = tr ? (tr.line || []) : ['//', '#'];
    lines.forEach(function (L, i) {
      var t = L.trim();
      if (!t) { info.blank++; return; }
      var isC = false;
      for (var k = 0; k < lineMark.length; k++) if (t.indexOf(lineMark[k]) === 0) isC = true;
      if (/^(?:\/\*|\*|\*\/)/.test(t)) isC = true;
      if (isC) info.comment++;
      else if (!codeLines[i] || !codeLines[i].trim()) info.comment++;   // inside a block comment
      else info.code++;
    });

    IMPORT.forEach(function (re) {
      for (var i = 0; i < bareLines.length; i++) {
        var m = re.exec(bareLines[i]);
        if (m && m[1] && info.imports.indexOf(m[1]) < 0) info.imports.push(m[1]);
      }
    });
    fromImports(bareLines, info.imports);
    EXPORT.forEach(function (re) {
      for (var i = 0; i < bareLines.length; i++) {
        var m = re.exec(bareLines[i]);
        if (m) {
          var nm = m[1] || file.name.replace(/\.[^.]+$/, '');
          if (info.exports.indexOf(nm) < 0) info.exports.push(nm);
        }
      }
    });

    /* Functions come from the real parser, so the picker in the UI and the
       flowchart it opens can never disagree about what a function is. */
    if (tr) {
      info.flowable = FF.isFlowable(file.lang);
      try {
        var p = FF.parseSource(raw, file.lang);
        if (p && !p.error) {
          info.functions = p.functions.map(function (f) {
            return { name: f.name, owner: f.owner, label: f.label, line: f.line };
          });
        }
      } catch (e) { info.error = 'parse: ' + (e && e.message || e); }
    }

    Object.keys(TOUCH).forEach(function (k) {
      var ln = anyHit(bareLines, TOUCH[k]);
      if (ln) info.touches[k] = ln;
    });

    /* A self-call is the one signal that needs the function list, so it is
       computed here rather than inside a regex rule.

       The name has to be unqualified to be a call on this function: `write` calling
       `fh.write(...)` is writing to a file, not recursing, and reading it as
       recursion put a Recursion chip on a four-line function that has no branch to
       stop at. `self.` and `this.` are the exception — a method reaching itself
       goes through the receiver, so those two spellings still count. */
    var selfCalls = [];
    info.functions.forEach(function (f) {
      if (!f.name) return;
      var stop = bodyEnd(codeLines, f.line, file.lang);
      var re = new RegExp('(?:^|[^.\\w$])(?:(?:self|this)\\.)?' +
                          f.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\(');
      for (var i = f.line; i < stop; i++) {
        if (re.test(codeLines[i])) { selfCalls.push({ name: f.name, line: i + 1 }); break; }
      }
    });

    /* `joined` stays the stripped code: the only whole-text rule asks whether a
       loop keyword exists, which is structure. Rules match bareLines and quote
       `lines` — found in the code, shown as the file writes it. */
    var joined = st.code;

    RULES.forEach(function (r) {
      var s = score(r, bareLines, joined, selfCalls, lines);
      if (s && s.points >= MIN_SCORE) {
        info.algos.push({ id: r.id, name: r.name, group: r.group, hint: r.hint,
                          score: Math.round(s.points * 10) / 10, evidence: s.evidence });
      }
    });

    Object.keys(info.touches).forEach(function (k) {
      info.algos.push({ id: 'io-' + k, name: TOUCH_LABEL[k], group: TOUCH_GROUP[k],
                        hint: 'an input/output channel this file uses', score: 2,
                        evidence: [{ line: info.touches[k], why: trim(lines[info.touches[k] - 1]) }] });
    });

    info.algos.sort(function (a, b) { return b.score - a.score; });
    if (FF.ml && FF.ml.classify) {
      info.ml = FF.ml.classify(raw);
    }
    return info;
  };

  /* ---------- the whole project ----------------------------------------- */

  /* Folders roll up their children: a folder "runs" whatever its files run,
     with the file count behind each name so `src/` saying "quick sort ×3"
     means three files, not three mentions. */
  FF.analyzeProject = function (proj, onProgress) {
    var perFile = {}, order = [];
    proj.files.forEach(function (f, i) {
      perFile[f.path] = FF.analyzeFile(f);
      order.push(f.path);
      if (onProgress && i % 40 === 0) onProgress(i, proj.files.length);
    });

    var folders = {};
    function bucket(dir) {
      if (!folders[dir]) {
        folders[dir] = { path: dir, files: 0, lines: 0, funcs: 0, algos: {},
                        touches: {}, langs: {} };
      }
      return folders[dir];
    }

    order.forEach(function (p) {
      var a = perFile[p], f = proj.byPath[p];
      var parts = p.split('/'); parts.pop();
      // Every ancestor, plus '' for the project root.
      for (var d = parts.length; d >= 0; d--) {
        var b = bucket(parts.slice(0, d).join('/'));
        b.files++; b.lines += a.lines; b.funcs += a.functions.length;
        if (f && !f.skip) b.langs[f.lang] = (b.langs[f.lang] || 0) + 1;
        a.algos.forEach(function (g) {
          var e = b.algos[g.id] || (b.algos[g.id] =
            { id: g.id, name: g.name, group: g.group, files: 0, score: 0, where: [] });
          e.files++; e.score += g.score;
          if (e.where.length < 6) e.where.push(p);
        });
        Object.keys(a.touches).forEach(function (k) { b.touches[k] = (b.touches[k] || 0) + 1; });
      }
    });

    Object.keys(folders).forEach(function (k) {
      var b = folders[k];
      b.top = Object.keys(b.algos).map(function (id) { return b.algos[id]; })
        .sort(function (x, y) { return y.score - x.score || y.files - x.files; });
      b.lang = Object.keys(b.langs).sort(function (x, y) { return b.langs[y] - b.langs[x]; })[0] || '';
    });

    var totals = { files: 0, read: 0, lines: 0, funcs: 0, langs: {}, algos: {}, ml: [] };
    var mlBuckets = {};
    proj.files.forEach(function (f) {
      totals.files++;
      if (f.skip) return;
      var pf = perFile[f.path];
      totals.read++;
      totals.lines += pf.lines;
      totals.funcs += pf.functions.length;
      totals.langs[f.lang] = (totals.langs[f.lang] || 0) + 1;
      if (pf.ml && pf.ml.predicted) {
        var mp = pf.ml.predicted;
        var mb = mlBuckets[mp.id] || (mlBuckets[mp.id] = {
          id: mp.id, label: mp.label, group: mp.group, files: 0, probSum: 0
        });
        mb.files++;
        mb.probSum += mp.prob;
      }
    });
    totals.ml = Object.keys(mlBuckets).map(function (id) {
      var b = mlBuckets[id];
      return {
        id: b.id, label: b.label, group: b.group, files: b.files,
        avgProb: Math.round((b.probSum / b.files) * 1000) / 1000
      };
    }).sort(function (a, b) { return b.files - a.files || b.avgProb - a.avgProb; });
    totals.algos = folders[''] ? folders[''].algos : {};
    totals.top = folders[''] ? folders[''].top : [];

    return { files: perFile, folders: folders, totals: totals };
  };

  /* The import graph, resolved to real paths where possible. Used by the DFD
     to draw module-to-module flows instead of guessing at them. */
  FF.importGraph = function (proj, analysis) {
    var edges = [], seen = {};
    proj.files.forEach(function (f) {
      var a = analysis.files[f.path];
      if (!a) return;
      a.imports.forEach(function (spec) {
        var target = resolve(proj, f.path, spec);
        if (!target || target === f.path) return;
        var key = f.path + ' -> ' + target;
        if (seen[key]) return;
        seen[key] = 1;
        edges.push({ from: f.path, to: target, spec: spec });
      });
    });
    return edges;
  };

  var EXTS = ['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.java',
              '.go', '.rb', '.php', '.rs', '.dart', '.kt', '.swift', '.c', '.cpp', '.h'];

  /* Relative specs resolve against the importing file. A bare spec might still
     be a first-party module (Python packages, Java packages), so try it as a
     path too before giving up and calling it external. */
  function resolve(proj, from, spec) {
    var base = from.indexOf('/') >= 0 ? from.slice(0, from.lastIndexOf('/')) : '';
    var cands = [];
    if (/^\.\.?\//.test(spec)) cands.push(join(base, spec));
    else {
      cands.push(spec);
      cands.push(spec.replace(/\./g, '/'));
      cands.push(join(base, spec));
      cands.push(join(base, spec.replace(/\./g, '/')));
    }
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i].replace(/^\.\//, '');
      for (var e = 0; e < EXTS.length; e++) {
        if (proj.byPath[c + EXTS[e]]) return c + EXTS[e];
        if (proj.byPath[c + '/index' + EXTS[e]]) return c + '/index' + EXTS[e];
        if (proj.byPath[c + '/__init__' + EXTS[e]]) return c + '/__init__' + EXTS[e];
      }
    }
    return '';
  }

  function join(base, rel) {
    var parts = (base ? base.split('/') : []);
    rel.split('/').forEach(function (s) {
      if (s === '.' || s === '') return;
      if (s === '..') parts.pop();
      else parts.push(s);
    });
    return parts.join('/');
  }

  FF._analyzeRules = RULES;

})(window.FF);
