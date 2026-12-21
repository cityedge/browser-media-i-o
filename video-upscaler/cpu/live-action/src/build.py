"""Generate a portable SIMD microkernel and pack one specific Quality INT8 model.
Run with Python 3.10+; only the standard library is used.
"""
import base64, hashlib, struct
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parent
def proto(data):
    it=iter(data)
    def integer(b):
        return (b&127)+(128*integer(next(it)) if b>=128 else 0)
    for b in it:
        tag=integer(b)
        if tag%8==0: value=integer(next(it))
        elif tag%8==2: value=bytes(next(it) for _ in range(integer(next(it))))
        else: raise ValueError(tag)
        yield tag>>3,value

def read_model():
    data=(HERE/'qualityq.onnx').read_bytes()
    if hashlib.sha256(data).hexdigest()!='e246752f7c5a27421b86ddb85c9cbfaabe8d41afb4930db9ead6a838b2092d5c':
        raise ValueError('Unexpected weights. This build targets a specific network.')
    result={}
    for tag,contents in proto(dict(proto(data))[7]):
        if tag!=5: continue
        tensor=dict(proto(contents))
        dtype={1:'f',3:'b',6:'i'}.get(tensor[2])
        if not dtype: continue
        raw=tensor[9]
        result[tensor[8].decode()]=struct.unpack('<'+str(len(raw)//struct.calcsize(dtype))+dtype,raw)
    return result
if __name__=='__main__' and __import__('sys').argv[-1]=='inspect':
    for k,v in read_model().items():print(k,len(v),min(v),max(v))

def u(n):
    assert n>=0
    return bytes([n]) if n<128 else bytes([128+(n&127)])+u(n>>7)
def icon(n):
    def enc(i):
        if -64<=i<=63:return bytes([i&127])
        return bytes([128+(i&127)])+enc(i>>7)
    return b'\x41'+enc(n)
def size(b):return u(len(b))+b
def op(c):return bytes([c])
def simd(c):return b'\xfd'+u(c)
def get(i):return b'\x20'+u(i)
def put(i):return b'\x21'+u(i)
def add(i,delta):return get(i)+(get(delta[0]) if isinstance(delta,tuple) else icon(delta))+b'\x6a'+put(i)
def load(i,offset=0):return get(i)+simd(0)+u(4)+u(offset)
def store(offset=0):return simd(11)+u(4)+u(offset)
def loop():return b'\x03\x40'
def again(i):return get(i)+icon(1)+b'\x6b\x22'+u(i)+b'\x0d\x00\x0b'
def function(body):
    return size(b'\x02'+u(6)+op(127)+u(16)+op(123)+body+b'\x0b')
# Five i32 arguments, src at top-left of the patch, output at the first
# actual pixel, packed weights, input stride in bytes, four-pixel blocks.
SRC,DST,WEIGHT,STRIDE,BLOCKS,P,K,G,Y,TMP,SPARE=range(11)
W0,W1,V,ACC=11,12,13,14
def quant(first=False,fast=False):
    # Four pixels and eight output channels in registers. INT32 accumulators.
    unit=1 if fast else 2
    step=unit if first else 32*unit
    pairs=(1 if first else 24) if fast else (2 if first else 48)
    s=loop()+get(WEIGHT)+put(K)+icon(4)+put(G)+loop()+get(SRC)+put(P)
    for l in range(2):
        s+=load(K,l*16)+put(V)
        for j in range(4):s+=get(V)+put(ACC+2*j+l)
    s+=icon(3)+put(Y)+loop()
    for i in range(pairs):
        s+=load(K,64+i*32)+put(W0)+load(K,80+i*32)+put(W1)
        for j in range(4):
            s+=get(P)+simd(9)+u(0 if fast and first else 1 if first else 2)+u(j*step+4*i)+put(V)
            for l in range(2):
                a=ACC+2*j+l
                if fast:
                    s+=get(W0+l)+get(V)+get(a)+simd(0x113)+put(a)
                else:
                    s+=get(a)+get(V)+get(W0+l)+simd(0xba)+simd(0xae)+put(a)
    s+=add(P,(STRIDE,))+add(K,pairs*32)+again(Y)
    s+=get(K)+icon(3*pairs*32-32)+op(0x6b)+put(TMP)
    s+=load(TMP)+put(W0)+load(TMP,16)+put(W1)
    for j in range(4):
        s+=get(DST)
        for l in range(2):
            s+=get(ACC+2*j+l)+simd(0xfa)+get(W0+l)+simd(0xe6)+simd(0x6a)+simd(0xf8)
        if fast:
            s+=simd(0x85)+get(V)+simd(0x66)+simd(0x5b)+u(3)+u(j*32)+op(0)
        else:
            s+=simd(0x85)+icon(0)+simd(16)+simd(0x98)+icon(255)+simd(16)+simd(0x96)+store(j*64)
    s+=add(DST,unit*8)+add(K,64)+again(G)+add(SRC,4*step)+add(DST,unit*96)+again(BLOCKS)
    return function(s)

def final(scale,fast=False):
    unit=1 if fast else 2
    # FP32 convolution produces the four phases as lanes, in CRD order.
    s=loop()+get(WEIGHT)+put(K)+get(SRC)+put(P)
    for j in range(4):s+=load(K)+put(ACC+j)
    s+=icon(3)+put(Y)+loop()
    for i in range(96):
        s+=load(K,16+i*16)+put(W0)
        for j in range(4):
            s+=get(ACC+j)+get(P)+op(0x2d if fast else 0x2f)+u(unit-1)+u((j*32+i)*unit)+op(0xb3)+op(0x43)+struct.pack('<f',scale)+op(0x94)
            s+=simd(0x13)+get(W0)+simd(0xe6)+simd(0xe4)+put(ACC+j)
    s+=add(P,(STRIDE,))+add(K,96*16)+again(Y)
    for j in range(4):s+=get(DST)+get(ACC+j)+store(16*j)
    return function(s+add(DST,64)+add(SRC,128*unit)+again(BLOCKS))
def module(fs):
    def sec(i,data):return op(i)+size(data)
    r=b'\0asm\1\0\0\0'+sec(1,b'\1\x60\5'+op(127)*5+b'\0')
    r+=sec(3,u(len(fs))+b'\0'*len(fs))+sec(5,b'\1\0\1')
    exports=size(b'memory')+b'\2\0'
    for i,name in enumerate(fs):exports+=size(name.encode())+b'\0'+u(i)
    return r+sec(7,u(len(fs)+1)+exports)+sec(10,u(len(fs))+b''.join(fs.values()))
def f32(n):return struct.unpack('<f',struct.pack('<f',n))[0]
def pack(fast=False):
    data=read_model()
    b=bytearray()
    def emit(t,*xs):b.extend(struct.pack('<'+str(len(xs))+t,*xs))
    sx=data['xs'][0]
    offsets=[]
    for i in range(6):
        offsets.append(len(b))
        name='conv'+str(i)
        w=data[name+'w']
        sy=data[name+'ys'][0]
        for g in range(0,32,8):
            emit('i',*data[name+'b'][g:g+8])
            emit('f',*(f32(v*sx)/sy for v in data[name+'s'][g:g+8]))
            for y in range(3):
                for k in range(0,4 if i==0 else 96,4 if fast else 2):
                    for out in range(g,g+8):
                        for c in range(k,k+(4 if fast else 2)):
                            val=(w[out*9+y*3+c] if c<3 else 0) if i==0 else w[(out*32+c%32)*9+y*3+c//32]
                            emit('b' if fast else 'h',val)
        sx=sy
    offsets.append(len(b))
    emit('f',*data['conv6b'])
    for t in range(9):
        for c in range(32):
            for out in range(4):emit('f',data['conv6w'][(out*32+c)*9+t])
    fs=dict(first=quant(True,fast),hidden=quant(False,fast),last=final(sx,fast))
    if fast:
        # Only opt in when the engine provides a nonsaturating signed-by-unsigned dot.
        fs['probe']=function(get(0)+load(0)+load(0,16)+load(0,32)+simd(0x113)+store())
    return module(fs),b,offsets

if __name__=='__main__':
    blob,model,offsets=pack()
    print(len(blob),len(model),offsets)
    source=(HERE/'runtime.js').read_text(encoding='utf-8')
    accel,compact,other=pack(True)
    source=source.replace('__FAST_OFFSETS__',str(other))
    for k,v in [('KERNEL',blob),('MODEL',model),('FAST',accel),('COMPACT',compact)]:
        source=source.replace('__'+k+'__',base64.b64encode(v).decode())
    source=source.replace('__OFFSETS__',str(offsets))
    lic=(ROOT/'LICENSE-LiveActionSR.txt').read_text()
    (ROOT/'browser-sr.js').write_text('/* LiveActionSR model license\n'+lic+'\n*/\n'+source,encoding='utf-8')
