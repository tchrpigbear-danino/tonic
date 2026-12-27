import zlib, struct, math, sys
BG=(23,23,26); RING=(58,58,66); ACC=(124,131,255); DOT=(242,240,236)
def cover(x,y,S):
    cx=cy=S/2; R=0.30*S; w=0.13*S; dx=x-cx; dy=y-cy; d=math.hypot(dx,dy)
    if d<=0.075*S: return DOT
    a0=-math.pi/2; a1=-math.pi/6
    if abs(d-R)<=w/2:
        a=math.atan2(dy,dx)
        if a0<=a<=a1: return ACC
    for a in (a0,a1):
        if math.hypot(x-(cx+R*math.cos(a)), y-(cy+R*math.sin(a)))<=w/2: return ACC
    if abs(d-R)<=w/2: return RING
    return BG
def png(S,path,ss=4):
    rows=bytearray()
    for py in range(S):
        rows.append(0)
        for px in range(S):
            r=g=b=0
            for sy in range(ss):
                for sx in range(ss):
                    c=cover(px+(sx+.5)/ss, py+(sy+.5)/ss, S); r+=c[0]; g+=c[1]; b+=c[2]
            n=ss*ss; rows+=bytes((r//n,g//n,b//n))
    def chunk(t,d): return struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
    open(path,'wb').write(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',S,S,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(bytes(rows),9))+chunk(b'IEND',b''))
out=sys.argv[1]
png(180,out+'/apple-touch-icon.png'); png(192,out+'/icon-192.png'); png(512,out+'/icon-512.png',3)
