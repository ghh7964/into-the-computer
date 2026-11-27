(function(){let e=`314.0.7`,t=`https://cdn.jsdelivr.net/pyodide/v${e}/full/`,n=self,r=e=>n.postMessage(e),i=String.raw`
import sys, json, math, traceback

__judge_FILE = '<student>'

class __judge_Out:
    def __init__(self, limit):
        self.parts = []
        self.size = 0
        self.limit = limit
        self.cut = False
    def write(self, s):
        s = str(s)
        if self.size < self.limit:
            take = s[: self.limit - self.size]
            self.parts.append(take)
            self.size += len(take)
            if len(take) < len(s):
                self.cut = True
        elif s:
            self.cut = True
        return len(s)
    def flush(self):
        pass
    def text(self):
        t = ''.join(self.parts)
        if self.cut:
            t += '\n… (출력이 너무 길어서 뒷부분은 줄였어요)'
        return t

def __judge_value(v, depth=0):
    if v is None:
        return {'t': 'none'}
    if isinstance(v, bool):
        return {'t': 'bool', 'v': v}
    if isinstance(v, int):
        if abs(v) < 2 ** 53:
            return {'t': 'int', 'v': v}
        return {'t': 'other', 'type': '아주 큰 정수'}
    if isinstance(v, float):
        return {'t': 'float', 'v': v if math.isfinite(v) else 0}
    if isinstance(v, str):
        return {'t': 'str', 'v': v[:200]}
    if isinstance(v, (tuple, list)) and depth < 3:
        items = [__judge_value(x, depth + 1) for x in list(v)[:20]]
        return {'t': 'tuple' if isinstance(v, tuple) else 'list', 'items': items}
    return {'t': 'other', 'type': type(v).__name__}

def __judge_line(exc):
    line = None
    for fr in traceback.extract_tb(exc.__traceback__):
        if fr.filename == __judge_FILE:
            line = fr.lineno
    return line

def __judge_fail(phase, exc, out):
    return json.dumps({'ok': False, 'phase': phase, 'errorType': type(exc).__name__,
                       'message': str(exc)[:300], 'line': __judge_line(exc), 'stdout': out.text()})

def __judge_run(code, fn_name, args_json):
    out = __judge_Out(4000)
    old_out = sys.stdout
    sys.stdout = out
    try:
        try:
            compiled = compile(code, __judge_FILE, 'exec')
        except SyntaxError as e:
            return json.dumps({'ok': False, 'phase': 'syntax', 'errorType': type(e).__name__,
                               'message': str(e.msg)[:300], 'line': e.lineno, 'stdout': out.text()})
        ns = {'__name__': '__main__'}
        try:
            exec(compiled, ns)
        except BaseException as e:
            return __judge_fail('define', e, out)
        fn = ns.get(fn_name)
        if not callable(fn):
            return json.dumps({'ok': False, 'phase': 'missing', 'errorType': 'NameError',
                               'message': "name '%s' is not defined" % fn_name, 'line': None, 'stdout': out.text()})
        try:
            value = fn(*json.loads(args_json))
        except BaseException as e:
            return __judge_fail('call', e, out)
        try:
            r = repr(value)
        except BaseException:
            r = '?'
        return json.dumps({'ok': True, 'value': __judge_value(value), 'repr': r[:300], 'stdout': out.text()})
    finally:
        sys.stdout = old_out

class __judge_Stop(BaseException):
    pass

def __judge_num(v):
    if isinstance(v, int) and not isinstance(v, bool) and abs(v) < 2 ** 53:
        return v
    return None

def __judge_trace(code, fn_name, args_json, limit):
    # mid를 고르는 줄(mid = …)이 끝날 때마다 low, high, mid, data[mid]를 적는다. limit번 적으면 함수를 멈춘다.
    import re
    mid_lines = {i + 1 for i, l in enumerate(code.split('\n')) if re.match(r'\s*mid\s*=(?!=)', l)}
    rows = []
    out = __judge_Out(0)
    old_out = sys.stdout
    sys.stdout = out
    try:
        try:
            compiled = compile(code, __judge_FILE, 'exec')
            ns = {'__name__': '__main__'}
            exec(compiled, ns)
        except BaseException:
            return json.dumps({'ok': False})
        fn = ns.get(fn_name)
        target_code = getattr(fn, '__code__', None)
        if target_code is None:
            return json.dumps({'ok': False})
        state = {'prev': None}
        def local_trace(frame, event, arg):
            if event == 'line':
                if state['prev'] in mid_lines:
                    loc = frame.f_locals
                    mid = __judge_num(loc.get('mid'))
                    value = None
                    try:
                        if mid is not None:
                            value = __judge_num(loc.get('data')[mid])
                    except BaseException:
                        value = None
                    rows.append({'low': __judge_num(loc.get('low')), 'high': __judge_num(loc.get('high')), 'mid': mid, 'value': value})
                    if len(rows) >= limit:
                        raise __judge_Stop()
                state['prev'] = frame.f_lineno
            return local_trace
        def global_trace(frame, event, arg):
            if event == 'call' and frame.f_code is target_code:
                return local_trace
            return None
        stopped = False
        sys.settrace(global_trace)
        try:
            fn(*json.loads(args_json))
        except __judge_Stop:
            stopped = True
        except BaseException:
            pass
        finally:
            sys.settrace(None)
        return json.dumps({'ok': True, 'rows': rows, 'stopped': stopped})
    finally:
        sys.stdout = old_out

class __judge_RecStop(BaseException):
    pass

class __judge_RecList(list):
    # 학생 함수에 넘기는 리스트. 몇 번째 칸을 읽었는지 적는다(list를 상속해 isinstance(x, list)는 그대로 참).
    # 한 칸 읽기는 ['g', i], 한꺼번에 읽기(슬라이스·in·index·count)는 ['b', op, 칸들]. 적은 수가 limit을 넘으면 멈춘다.
    def __init__(self, items, log, limit):
        list.__init__(self, items)
        self.__log = log
        self.__limit = limit
    def __note(self, ev):
        log = self.__log
        if log['capped'] or len(log['events']) >= self.__limit:
            log['capped'] = True
            raise type(self).stop_error()
        log['events'].append(ev)
    def __getitem__(self, key):
        n = list.__len__(self)
        if isinstance(key, slice):
            self.__note(['b', 'slice', list(range(n))[key]])
        elif isinstance(key, int):
            i = key + n if key < 0 else key
            if 0 <= i < n:
                self.__note(['g', i])
        return list.__getitem__(self, key)
    def __iter__(self):
        i = 0
        while i < list.__len__(self):
            self.__note(['g', i])
            yield list.__getitem__(self, i)
            i += 1
    def __reversed__(self):
        i = list.__len__(self) - 1
        while i >= 0:
            if i < list.__len__(self):
                self.__note(['g', i])
                yield list.__getitem__(self, i)
            i -= 1
    def __scan(self, op, value, start, stop):
        # in·index처럼 앞에서부터 같은 값을 만날 때까지 읽는 칸
        n = list.__len__(self)
        cells = []
        for i in range(n)[slice(start, stop)]:
            cells.append(i)
            if list.__getitem__(self, i) == value:
                break
        self.__note(['b', op, cells])
    def __contains__(self, value):
        self.__scan('in', value, None, None)
        return list.__contains__(self, value)
    def index(self, value, *args):
        self.__scan('index', value, *(list(args) + [None, None])[:2])
        return list.index(self, value, *args)
    def count(self, value):
        self.__note(['b', 'count', list(range(list.__len__(self)))])
        return list.count(self, value)
    def copy(self):
        self.__note(['b', 'slice', list(range(list.__len__(self)))])
        return list.copy(self)

# 클래스 안에서 __judge_RecStop이라고 쓰면 이름이 바뀌어(name mangling) 찾지 못한다. 클래스 속성으로 넘긴다
__judge_RecList.stop_error = __judge_RecStop

def __judge_record(code, fn_name, args_json, limit):
    # 채점 run과 같게 돌리되 첫 인자(리스트)를 읽기를 적는 리스트로 바꾼다. 결과 모양은 content/practice/access.ts RecordReply.
    log = {'events': [], 'capped': False}
    def done(result):
        return json.dumps({'events': log['events'], 'capped': log['capped'], 'result': None if log['capped'] else result})
    out = __judge_Out(0)
    old_out = sys.stdout
    sys.stdout = out
    try:
        try:
            compiled = compile(code, __judge_FILE, 'exec')
        except SyntaxError as e:
            return done({'ok': False, 'phase': 'syntax', 'errorType': type(e).__name__,
                         'message': str(e.msg)[:300], 'line': e.lineno, 'stdout': ''})
        ns = {'__name__': '__main__'}
        try:
            exec(compiled, ns)
        except BaseException as e:
            return done(json.loads(__judge_fail('define', e, out)))
        fn = ns.get(fn_name)
        if not callable(fn):
            return done({'ok': False, 'phase': 'missing', 'errorType': 'NameError',
                         'message': "name '%s' is not defined" % fn_name, 'line': None, 'stdout': ''})
        args = json.loads(args_json)
        if args and isinstance(args[0], list):
            args[0] = __judge_RecList(args[0], log, limit)
        try:
            value = fn(*args)
        except BaseException as e:
            return done(json.loads(__judge_fail('call', e, out)))
        return done({'ok': True, 'value': __judge_value(value), 'repr': '', 'stdout': ''})
    finally:
        sys.stdout = old_out
`,a=null,o=null,s=null,c=null;async function l(){try{let n=await(await import(
/* @vite-ignore */
`${t}pyodide.mjs`)).loadPyodide({indexURL:t});n.setStdin({error:!0}),n.setStdout({batched:()=>{}}),n.setStderr({batched:()=>{}}),n.runPython(i),o=n.globals.get(`__judge_run`),s=n.globals.get(`__judge_trace`),c=n.globals.get(`__judge_record`),a=n,r({type:`ready`,version:n.version??e})}catch(e){r({type:`load-error`,message:e instanceof Error?e.message:String(e)})}}n.addEventListener(`message`,e=>{let t=e.data;if(t.type===`run`){if(!a||!o||!s||!c)r({type:`result`,id:t.id,json:null,message:`파이썬이 아직 준비되지 않았어요.`});else try{let e=JSON.stringify(t.args),n=t.mode===`trace`?s(t.code,t.fn,e,t.limit??8):t.mode===`record`?c(t.code,t.fn,e,t.limit??64):o(t.code,t.fn,e);r({type:`result`,id:t.id,json:String(n)})}catch(e){r({type:`result`,id:t.id,json:null,message:e instanceof Error?e.message:String(e)})}}}),l()})();