/**
 * O léxico da *Geometría* de Baldor: as palavras de 4 letras ou mais (minúsculas, sem acento) que o OCR do
 * livro leu ao menos uma vez na prosa dos capítulos (pp. 14 a 430), 3.537 delas.
 *
 * Serve à trava da leitura por visão (`geometria-capture-guard.ts`): uma palavra que a visão escreve e que
 * nem o OCR do trecho, nem este léxico têm é candidata a invenção. Não é um dicionário de espanhol: é o
 * que o próprio livro diz, com o lixo que o tesseract às vezes repete. Gerado do PDF com o OCR refeito
 * (ADR 0014); acrescentar uma palavra aqui é afrouxar a trava, e só se faz com um caso real.
 */
const WORDS = `
aabc aabce aabcquedara aabcy aabe aabo aacd aacdp aace aadb aadc aadm aaec aaesasnr aalo aambie
aamec aaob aarl abae abarcar abbo abca abcc abcd abcda abcde abcdea abcdef abcdefgh abcdg abcdhgfe
abcdya abce abcf abcgef abcgfe abcy abertura abes abfe abgf abmnl abnc abndl abnm abnmkefl abnml
aboc abocd abqueta abrevia abri abscis abscisa absenc absobre absoluto absurdo abycm acabamos acada
academia acando accosb acdh acdheg acdp aced acente aceptan acerca acfd acge acia aciendo acion acmi
acmn acmny acod acosb acostumbrarse actorizando actualmente acueducto acuer acuerdo acutangul
acutangulo adab adaiaa adal adas adef adelante adem ademas adios admite admiten admitidos admitimos
admitir adnn ados adra adrado adyacente adyacentes aecd afed afilado afirm afirmativo agds ages
agine agoc agonales agrupan agrupando agua agudo agudos ahora aikido ainara aint airey aismd aklm
akmn alab alabeadas alae alal alam alarco alas albores alcular alejandria alejandrino alejandro
aleje alelas alelepipedo aleman alentes ales alescribirla alestudiar algas algebra algu alguna
algunas alguno algunos alineados alla allar alnumero alogas alor alores alos alot alplantear alre
alrededor alteran alternos altiplano alto altodo altu altur altura alturaes alturas amas ambas
ambien ambos amdhke amen amerencias ametro amgsemostrar amiivalontose amob amoguer amos amplitud
amtal anal analisis analitica analoga analogamente anatomia ancho anchura anec aneca aner angie angu
angul angulares angulc angulo angulocualquieraza angulos angulosiguales angulossemejantes anguo
animales anmiln anmt anna anne annraranmdida anos ansitvo anterio anterior anteriores antes anti
antiguo antil antilogaritmo antilogaritmos aoasi aobservar aoce aocp aomp aoub aparato aparatos
aparece aparecen aparecer aparecian apastamba apiu aplica aplicacion aplicaciones aplicada aplican
aplicando aplicar aplico apolonio aportacion apote apotema apotemas appserva apro aproxima
aproximadamente aproximados apse aqua aque aquel aquellos aqui aralelasa aran arar aras
arbitrariamente arbol arco arcocapaz arcos arcosiguale arcoue area areas areass areatrapecio arec
aree ares arete ariato arieta ario arista aristaab aristas aristasy aristocrata aritmo arma armin
aros arpara arpu arqu arquimedes arquite arquitecturande arranque arta arte artificiales arva asco
asenb asenc asentado aseselunicoquesetoca asimetrico asimetricos asimismo asociamos asolo astronomia
astronomicos atal aten atenas atendiendo ateral atero atico atlanta atribui atribuido atribuye
aturaon aturas auco audi auge aumen aumenta aumentan aureo auxi auxili auxiliar auxiliares avec
avion awal axbxc axioma ayendo aygco ayor aztecas bajemos bala baldor bancario banieis barcos
bariceno barro barrunto base basedel bases basesy basica basta bastari bautizada bcde bella berlin
bernhard beta bghc bianos biectices bien birrectangulo bisector bisectores bisectr bisectriz blanca
blanzas blas blemas blicua bligono bncglf bocas bolando bolivian borde brad braicamente bral bres
bsena btanc btusangulo buque burt busca buscada buscado buscados buscamos buscar cabe cabo cada
cadatetraedro caedro caesh calcita calcul calcula calculados calculamos calcular calcularel
calcularias calcularla calculemos calculo cales cambiando cambiar camino cana canrmanta cante
cantidades canue canzada caos capas capaz capital capitulo capituloxxy cara caracter caracteres
caracteristica caracteristicas caractertransitivo caras carrozas cartesianas casi caso casohabria
casos casquete cassini cateto catetos cats causas ccion ccomena ccono ccosa ccosx cdefgh cdeh cemos
cenguos cent centes centesimales centra central centrales centro centrode centros centrossi ceramica
cerdas cerebros cero cerrada cescf cese cetera china cias cida cielo ciencia ciencias ciendo
cientifica cientifico cientificos cierta cierto ciertos cifra cifras cilindr cilindrica cilindro
cinco cindrosmue cinnra cion cionales ciones cios circ circu circular circulares circulart circulo
circulos circun circuncentro circunf circunfe circunfere circunferen circunferenc circunferenci
circunferencia circunferenciade circunferencias circunferent circuns circunscrita circunscrito
circunterencia circunterencias circuntferencias ciri civil civilizacion claridad clase clasica
clasificacion clasifican clasificar cmae cmede cmyi cnido coaciden cociente coclea cofijvgados
cogllano cogresses coifigida coin coinci coincida coincidan coincide coinciden coincidido coincidir
coincidira colores colum columna columnas combina combinado combo comcidia comerciante comienza como
comodo comoumm comp compara comparando comparar comparemos compas complejas complementarios
complemento complementos completa componen compre compren comprendida comprendidas comprendido
comprendidos compro comprobacion computo comu comun comunes concava concavas concavo concebir
concentricas concepto concibio conclusion concur concurren concurrentes condi condicio condiciones
condicionnes conica conicas conimamene conindepr conj conjugados conjunto conjuntos conmensurables
cono conocidos conocimientos conos conquista cons consecu consecuencia consecutivos consi conside
considera consideran considerando considerang considerar consideraron considerarse
considerasolamente consideremos consiguiendose consiste consondent const consta constituido
constituidos constituyen constituyene constru construccio construccion construccionauxiliar
construcciones construco construida construido construir construirse construirun construyamos
contacto conte contener contenida contenidas contiene contiguos continuacion continuidad
contoidepara contorno contrari contraria contrario conuna convenido convexa convexas convexo
convierten convirtio coordenadas coordenados coosa coplanarias copos corolario corolarios corona
corr correcto correr corres correspo correspon correspond corresponde corresponden correspondi
correspondie correspondien correspondient correspondiente correspondientes cort corta cortadas
cortado cortamos cortan cortanen cortar cortara cortarse corte corteza cosa cosaa cosacos cosacosb
cosas cosasena cosb cosc cose cosecante coseno cosenos cosenoy cosfp cosmonauta cost costa cosx
cosxx cosy cota cotangente cotangentes cotb cotc cotd cotg cotgo cotx coty cpabc creacion creciente
cripcion cristal cristales criticado crito cruz cruzan cruzarse csca csce cscg csctnculo csea csen
csenb csox csra ctan cterist ctos cuadr cuadra cuadrad cuadrada cuadradas cuadradasijos cuadrado
cuadrados cuadrangulares cuadrante cuadrantes cuadrilatero cuadrilateros cuaiquier cual cualquie
cualquier cualquiera cualt cuando cuant cuanto cuantos cuarta cuatro cubicas cubicos cubo cubos cuer
cuerda cuerdas cuerpo cuerpos cuerposgeometricos cuestiones cugudo culminar cultura cumpla cumplan
cumple cumplen cumplira cumqura cunferencia cunscrito cunscritos cunterencia curva curvas curvatura
curvilineas cuya cuyas cuyasas cuyo cuyos dabin dada dadas dado dados dadosunladoydosangu dadoy
dadxni dafe damente damos dandolea dara darian dase data datos dcdescriben ddal ddel debe deberaco
deca decadencia decag decagon decagono deci decia decima decimales decimos decimosque decir
decreciente deda dedo dedor deduc deduce deelos deep defi deficiente define definen definicion
definiciones definidas definir definitivamente deiaes deja dejamos dejaron dejo deldm dele dellado
delos delperfil delpoligonoregularde delpris delsegmento deltriangulo demas demos demost demostra
demostrac demostracio demostracion demostraciones demostrado demostrar demue demuestra denar
denominador depresio dera derando dere derecha derno desa desarrollando desc descartes descom
descompone descomponer descomponiendo descompuesto descompuestoen descompuestos describen
descubrieron descubrir desd desde desempenan designa designamos designan designando designar
designemos desigua desigual desigualdad desiguales despejando despues desusbasesmiden dete detecto
deter determi determin determina determinado determinados determinamas determinamos determinan
determinar detodos deun deyeb diacd diago diagona diagonal diagonales diagonalesde diagonalesiguales
diagrama dial diame diamet diametr diametro diametros dias diatomeas diatri dibujar dibujarlastes
dibujo dicas dice dich dicha dichas dichasrectas dicho dichoono dichos dicular diculares dida died
diedro diedros diedrova diente dieron diez dife difer diferen diferencia diferentes dilu dilucion
dime dimensi dimension dimensiones diocles diofta dios direccion directa directas diremos dirigidos
disci disenado dismi disociativa disp dispuestos dista distan distanc distancia distintos divid
divide dividen dividendo dividido divididos dividiendo dividimos dividir divisar division doblar
doble doblemos docente doctoral documento dode dodecaedro dodecaeedro dodecagono dogide dolmenes
donde donecortatambien dopeeremos dora dore dosneque dosrectas dosslas drada drado drados dremos
dsequivalente dtacemos duce ducto duda duea duius dupli duplica duplicamos duplicar duramente
durante duro duun eaudsibiwii ebsup eccion ecomona ecosb ecscx ecta ectang ecto ecuacion ecuaciones
ecunersa edad edara edel eden edida edificio edificios eexcicios efec efecto efectu efectuando efgh
efghe efghkl efghy eftifica egartimos egativas egergendicula egipcio egipcios ehicieron eimaginar
eirculo ejantes ejanza ejem ejemp ejemplo ejemplos ejercicio ejercicios ejercio ejes elarea elce
elcentro elcual elegida elel elelceentro elementos elevacion elevando elhet eliminar elivertice ella
elladoab ellas ello ellos elos elprisma elpunto eltdos eltriangulo emanera emas embargo emcncss
emediante emejantes emeso emietriestes emiperimetro emiplano emiplanos emmismo emos emplea empleando
empleo empreotos emuestra enabgr enados enanas encabeza encabezada encajar enceris encia encima
encontramos encontrar encontro encuentra encuentran encuentre encuentren endecagono endiculares
eneagono enel enemos enen enesta engendra engendrados engendran enipical enjajlustracion enla
enlarmanta enor enrosa ensenanzas ente entendio entera entero entesimales enti entod enton entonc
entonces entos entr entre entrtre enun enuncian enur envolvente envuelta epeono epresenta epresentan
eptagonos equeoe equi equiangulos equidistan equidistantes equilatero equiva equivale equivalente
equivalentes eral eras eratriz erculo erencia eresultaigual erior eristicas erpos errores ertice
ertices esaal esas esca escolio escomponiendo escribe escribimos escribio escribir escribirse esea
esel eselqueti eseltriangulo eseminentemente eseoalaedel esequ esfe esfera esferas esferica esferico
esferoide esigna esignan esla esnm esnnega esos esosa espa espacial espacio especial especiales
especie especificar espectaculares espectro espiral esplendor esqueens esta establecer estableciendo
estacomprendido estados estamos estampada estan estanecosde estar estaria estarsugerida estas estase
estasvariacione este estee esteritas estetipode esto estoes estos estra estratos estratosfe estrella
estrellademar estrellado estrelladoeste estudia estudiaremos estudio estudios esun esunpena etcet
etcetera etfectuando etodos etra etraedros etria etrica etricas etro euclideas euclides euclidiano
euelides evalquiera even evidencias evidentes exactamente excepto exceso exinscrito exist existe
existen existencia existente existia experiencias explementario expli explicado explicarlo explicita
exponen exponente expresa expresan expresando expresar expresara expresiones expues extendido extens
exteri exterior exteriores exteriormente externos extiende extranas extrayendo extremo extremos
facil faciles facilita factor factore factorizando falso falta fami faro fciarnririn feciangula
fenicios ferencia fesa fetos fgby fgche fghkl fgua fhigura fiat fiay ficamente ficos figaj figra
figs figu figua figuea figuiab figur figura figuraa figuraestan figuras fiinra fila filosofia
finalmente finiura fisi fisica fito fondo form forma formada formado formados forman formand
formando formandose formapar formar formara formaran formas forme formula formulas fornia foya fqqua
ftana fueoafnees fuera fuere fueron funci funcion funcionen funciones funcionestrigono fundam
fundamental fundamentos fundir futuro galena gamma ganan gavalieri gcos gencia gene general
generalidades generalizacion generalizado generalme generalmente generatriz gentes geodesi geologia
geomelria geomenteo geometra geometras geometria geometrias geometrica geometricas geometrico
geometricos geoquim ghykl gidosen gina gira girar girasse giro gize gmento gmentos gnifi golitca
gomstruc gono goras gracias grado graduados graficame graficamen graficamente grafico gran grande
grandes grandiosos greca grie griega griegadentro griego griegos gtanme gual gudo guiar gular
gulares gulo gulos guos gura guuales gxomena haber habia habla habra habria hace hacemos hacer
hacerles hacia haciendo haifa halanzado halarab hall halla hallamos hallando hallar hallarel
hallarelangulo hallaremos hallarl hallarla hallarlas hallarlos hals hasta haytrianguloscomo hechas
hecho hemisferi hemos heptagono herencia heron hexaedro hexaedroregular hexaedroy hexag hexagonal
hexagonales hexagono hexagonos hexigeno hicieron hiinscrito hinot hipa hipo hipocrates hipolesis
hipot hipote hipoten hipotenusa hipotes hipotesi hipotesis historia hizo hnmlr hombre homol
homologas homologoghd homologos horiz horizontal horizonte house hoyos huella humana humans huso
huygens iatrices ibicos ibimos ibles icas ices icosaedro icter icula icular idea iden identico
identidad identidades ideo ides idiferencia iend iendo ientes iere iertos iferencia iferencias ifga
ifgra ifgua ifqra ifra iggs igosceles igua igual iguala igualdad igualdades iguale iguales
igualmente igui igulo igunos ihgua ihirl iinaoa iinnan ilatero iluminado ilustra ilustracion imagen
imagenes imaginado imaginarias imaginemos imasd imenl imetri imetro imfintd impartio implificando
impor importancia imposible imprimir inai inal inamgula inarual incas incento incid inclinacion
incluida incognit inconmensura inconmensurables indefinidame indica indicadas indice indio indios
indirectay ineastrigonometricasdecada inferior infinita infinito infinitos infinitospun ingeniero
ingente ingles ingun inicial inicio inmediatamente inmm inneo inorganicos inscri inscribamos
inscribible inscrit inscrita inscrito inscritoen inscritos insd inspiro intal intala inteligencia
intemos inter interc intercambiando interesan interio interior interiora interiore interiores
interiormente interno internos interpolacion interseccion intersecciones intrinse introducen inuales
invento inversa inverso invertido investigar investigarlo ionales ipot ipotesis iquales irarmirl
ircul ircunf ircunferencia ircunferencias ircunscrita irracional iscrito isenasenb ismo isosceles
isuma itado iuvila ivalentes iver ivos iwwa izquierda izzxed jejmojeo jerda jese jguales jodos jonal
jonales juidistan juivalente juntos kant kgua khufu klmn kmny laaltura laalturadeltroncomide laapot
laapotem laapotema labc laborioso labrados lacc lacircunferencia lacurvatura lade ladi ladireccion
lado ladoa ladodel ladodeun ladoos lados ladosab ladosde ladoso laeircunferencia lafisoido laiguald
laigura lala lallar lamamos lamina lamisma land lane lano lanos lanx lanzfizadera laob laoc
laotraestangente lapiz lara larazondedoss larecta lares largo larina laropiedades lascaras
lasdefiniciones lassemi lasucesion latangente late lateral laterales lateralesson lbcc leer lees
lefa legado leganes lelas lelos lemento leoa leoremade letra letras letrasa levantar lialt liar
liares libro licul lidad lificando ligonos lila lilall limape limi limit limita limitada limitado
limitados limitan limitarda limite limites linea lineas literal literato llall llam llama llamad
llamada llamadas llamado llamamos llaman llamando llamapoligonal llamar llamaremos llanll llano
llegando llego lleva llevae llevamos llevan llevar llevemos lllama llos loaena loba lobatschewski
localizaenla localizar loga logarit logaritm logaritmo logaritmos logb logc logd logm logp logr
lograron logro logsen logtan logw logx logz lomas longi longit longitud longitudes losamenos
losangulos losconsecuentes losimismos losortoedros lospus losradios lostriangulosabc lsrael luego
lueja lugar lunula lustr maarsa mabn macion maderas maes magia magistrales magno mail major
manecillas manejo manera maneraqueempieza mangentos mani manti mantisa maralelogramos maravillosa
mard mare maromaics marquemos masallriloan masc mastiles matematica matematicas maximo maximos mayas
mayat mayo mayor mayores mayuscu maza mbra mbre media mediana medianas mediante mediatrices
mediatriz medicion medida medidadel medidas medio medios medir medite mejant mejor meme memoria
memossel menique meno menon menor menores menoresque menos ment mente mentee mento mentos meos
mercancias merito mero meros mesas mesolablo metal metodo metra metriase metrica metricas metro mets
mezclo miarirarin microscopicas mida midan mide miden mides miembro miembros miemomodo migadas milan
milenio mileto milnta milo mimi minadac minid minima minimo mins minuendo minuscula minuto minutos
miplano mirada misma mismas mismo mismonumero mismos mistico mitad mitades mivinla mlolirn mmab mmae
mmismma mnpq mnpqat mnpqrt mobius moderna moderno modernos modo mods momentos moniene monosfunciones
mormandose mostro movim movimiento mprendido muestra mugen multipli multiplicacion multiplicada
multiplicado multiplicando multiplicar mundo murio musculos museo mutuamente nace nadie naindar
naleular nalniar nalogam namadmdida namda nanaida narmian naturales naturaleza navegacion naves
nbporsernelpuntomedioporhipotesis ncho ncia ncias ncomedes ncosa ndicular ndido necesaria necesario
necesi necesita nega negar negativas negativos nemos nerse nesta neta nfaro nfere nferencia
nferencias ngulo nhandid niana niatannia nica nicolas ningun ninguno nino nirac nirmintaronnia nivel
nkhlin nlinmna nmpcn nnte node nombra nombre nombres noqy nores norfartamaonta normal norte nota
notablemente notables noteseeadrent notod nrarede nrinta nscritoen nterseccion ntiea ntonces ntre
nuede nuestra nuestras nuestro nueva nuevas nueve nuevos nuimaoara nula nume numera numerador
numericos numero numerode numeroreal numeros nunca nusas oacby oalas obar oblicua oblicuangulo
oblicuangulos oblicuas oblicuo oblicuos obra obras observ observa observacion observaron observemos
obsservese obstante obte obtenemos obtener obtenert obtenidas obtie obtiene obtienen obtusa
obtusanguio obtusangulo obtuso oceanografia ocho ocian octaedro octagonal octagono ocualeslageometri
ocupar ocupara ocuparan ocupo odemos oenque oetricas ofioce ofrecen ogari oiala oido oiegonedes ojos
olig oligonal oligonos olla ologos olucion olvidar ometria omuenta once onces onda ondas ondientes
ones oniendo onmensurable onsecutivos onsiste onstruccion ontorno oonecaaron oordenadas opera
operacig operacion operaciones opone oponen oponerse optica opualges opuest opuesto opuestos orario
oras orcenadamente orden ordenada ordenadamente ordenadas ordenando ores origen origi origina
originada orresponde orta ortan orti ortoedro osceles osesmayor ostenta ostracion otal otambien
otema otenemos otra otras otri otricas otro otros paciales padre palabra palment pangeometria papel
papiro para parabola parademostrar parale paralela paralelaa paralelas paralelepiped paralelepipedo
paralelismo paralelo paralelog paralelogram paralelogramo paralelogramocomo paralelogramos paralelos
paralelosy pare parece parecen pared pares parida parte parteinferior partes partesiguales
particulares partida partir partirdeun pasa pasado pasan pasando pasar pasarian pascal pase paso
pateen pctangulos peciivamente pectivamente pelota pendicular penta pentag pentagono pentagonos
pentedecagono pequena pequeno percatamos perdipres perfec perfeccion perfectos perga perime perimet
perimetro perimetros permita permiten pero perpen perpend perpendi perpendicu perpendicul
perpendicula perpendicular perpendiculare perpendiculares perpendicularidad pert pertectas pertene
pertenece pertenecen perteneceriaa pesun piadel piedad piedras pies pira piramide piramides
piritayala piso pita pitag pitagoras piti plan plana plannopasa plano planos plant plar plas plato
platon plement plementa plicand plomada pluma pluralidad pndgonodoasdo pnto poap podra podremos
podriamos poeta pofigonstruegjon polar poli polied poliedro poliedros polig poligo poligonal
poligonalenvuelta poligonales poligono poligonos poligs polonio pond ponde pondiente pondientes pone
ponen pong pora porab poradyacentes porarea porci porcion porcionada pordos poref porempy poren
porequidistarde porhipotesis porlos pormiedio porn pornterpg poroponerse porp porque porquee porr
porre porser porserel porsuperficiescurvas port portante portanto portantosa porte portener
porteneriguales porun posi posible posibles posicion posiciones positiva positivo positivos post
postulado postulados potencia potenusay potesis pour practic practica precisamente precolom
precursor preliminar prendido preparado preparamos presen presentar prestar primas prime primer
primera primero primeros principio priq pris prisma prismaacdheg prismaqueda prismas prismasque
prismatriangular probablemente probar probariamos probarlo problema proceder procederiasane
procedimiento prod prodigio produ produce produci producido producto productos prolo prolongacion
prolonguemos prolonguen prop propiedad propiedades propor proporci proporcie proporcig proporcio
proporcion proporcionadas proporcional proporcionales proporcionalidad proporciones proposicion
proposiciones protegido proximos proy proyec proyecci proyeccio proyeccion proyeccione proyecciones
prue psuperim ptolo ptos pudiendo pueblo puede pueden pues puieny puis pulgadas pulgadasy puloy puni
puno punte punto puntoacomun puntof puntos puntosde puntoto quecomo queda quedado quedando quedara
quedaran quede queee quejes quel queremos queria queriamos ques quese quesea questien quetodos quien
quier quiera quiere quince quio quisiera quita quivalentes raaxr rables racion racter rada radi
radian radianes radica radical radio radios radiosr rados raices raiz ralala ralela ralo rama
ramdina ramide ramnilsta rango rano ratriz ravilloso rayo razol razon razones rcular rcunscrito
reales realidad realizacioninvento realizados recibe reciben reciprocamente reciproco reciprocos
recordando recorrian rect recta rectangu rectanguic rectangulares rectangulo rectangulos rectano
rectas recti rectilineo rectilineos recto rectos redondos reduccion reduciendo referente refiere
reflejadas regio registran reglas regul regular regulare regulares regularinscritoen regule relaci
relacio relacion relaciones relativas relatividad relegada religion reloj rema rena rencia rene reos
repiten representa representadas representado representan representar requicres rertannuln resfa
resolucion resolv resolver resolviend resolviendo resp respec respectiva respectivamen
respectivamente respecto respondientes resta restamo restamos restando restar resu resuelta resuelto
resuelvecomo resulta resultado resultando resumen revoluc revolucion rhind riangulo riangulos
rianmiia riemann rigonometricas rios ristica riyuia rjar rminan rmyuauc rnmnarar rocas rodeado
roducto romano romanos romb rombo romboide rompio roof roporcional roporcionales rota rotacion rque
rradio rraneo rrectas rrollo rseccio rtan rtir rtoedr rtoento rueda ruedas ruptura ruso sabemos
saber sabi sabian sabiendo sabios sacan sacando sacandofactorcomun saco salismbetam saqueos
saralelos sariangularesen satomar sauojouny sbordad scrito sculas sean seca secante secantes secc
seccion secd secfb seco seconoce secta secto sector sectores secx segm segme segmen segmento
segmentos segmentosab segmentosiguale segrenoab segriertoap segtindo seguira segun segunda segundo
segundos sein seis selaa sellama sellovan selyo sema semej semejante semejantes semejanza semejanzas
semi semicir semicircular semicircunferencia semicircunferencias semicircuntferencia semieje semiin
semiinscrito semiperimetro semiplano semiplanos semirr semirrecta semirrectas semisuma
semmendiculares sena senacos senacsra senala senalamos senalar senasenb senasenbsenca senasenf senb
senba senbc senbcosa senbcosb senc send seney seng sengu seninacta senlog seno senodeleylademedio
senometr senos senovaria senp sens sent senta sentido sentidos senx seny separacion separando sera
seradyacentes seraigual seran seres seri seria serian serie serito servi servicio seseen sesjo seta
seunen sexagesimal sexagesimales shanghai sherage siab siac sial siam sicd sicort sideral siderando
sido sidos siempre sien siend siendo sier siete sietegolores siga siglo siglos sign significa signo
siguales siguen siguie siguiente siguientes siiea sila silas siles silicatos silosa simbolo simbolos
simetria simetrico simetricos simolificando simple simpleque simples simpli simplificand
simplificando simplificar sino sinonimos siones siqa siqb siqt sirve sirven sirvio sisi sismicas
sison siste sistema sistemade sitienen sitrazamos situa situadas situados siuna siunimos siza sizaob
sizb sobre sobreacya sobrelarecta sola solamente solar solido solidos solo solucio solucion
soluciones sombras sona sonda sone soni soniguales sonlos sonmas sonmm sonn sonus sooso sostiene
spacio spectivamente srena ssatd ssen ssimales staneado stas staslu stos structor stulados suamenta
suarista subindice subs subtendido subtendidos sucesion sucesiones sucesivamente suees suele suelen
sueras suficiente sugiere sulva suma suman sumando sumar sumarios sumas sumay superficie superficies
superio superior superponer superpuestos suple suplemen suplementarios suplemento suplementos
suponer supongamos suprimimos supuesto surcan suscin suse sustancia susti sustitucion sustituir
sustituto sustituye sustituyen sustituyendo sustituyendoresulta sustraccion sustraendo susuplemento
sutra suya taac tabl tabla tablas tacto taedro tahuanacos tales tall talque tama tamano tambi tambie
tambien tambiena tambienpodemosusartresletras tame tamente tamos tana tanatan tanb tanc tancia
tancias tand tang tangantes tange tangencia tangente tangentes tano tanpequena tantas tante tanto
tantos tanx tany tara tarios tecnica teddalgunosaxiomas telas telescopio tema tematica teme templo
tendr tendran tendremos tendremosque tendri tendriamo tendriamos tene tenem teneme tenemo tenemos
tenemosqu tener tenga tengan tenicur tenido teniendo tennen teor teorema teoremas teoria terce
tercer tercera tercio teres terior termina terminada terminal termino terminos terreno terrestre
terseccion tesis tetas teti tetrae tetraedro tetraedrofobtaedro tetraedros tical ticular tidades
tiempo tien tiende tiene tienen tienenvertices tienn tierna tierra ties timeo timet timetr timi tina
tipo titulada tiva tivas tivosam tlallt tnarirne tnguo toda todas todo todos toedro toma tomada
tomamos toman tomando tomar tomas tomaun tomemos tomo topologia topologo tormada torresomana total
totald trabajo tracemo tracemos tracemoseldiametromn tracemosla tracemospor tracerosha tracion
traedro tral tranl transbordador transformacion transformando transformar transitivo transponiendo
transportadores transversal transversales trantl trapecio trapecios trapezoide trapezoides trar
trario trasponie trasponiendo trata tratara tratese traza trazada trazado trazamos trazamosda trazan
trazando trazar trazarac trazarse trazo trazos tres tria trian trianc triang triangu triangul
triangulares triangule triangulo triangulos triangulosao triard triay triedros trig trigometria
trigon trigona trigono trigonom trigonometri trigonometria trigonometrica trigonometricas
trigonometrico trime trinomio trnl tronc tronco troncos troncoy tros truir truncado ttranmn
ttriangulo tual tuan tudio turquesa tuvo uaalal uacion uadrados uales uando ucto udoc ueaaru uenpoaa
uesta uesto uevo uggar uiayuiai uiera uiiu uimica ulares ulas ullcaad ultima ultimo ulysse umero
umeros umlia unabelleza unac unade unaepoposicion unaie unamos unangulo unao unaxcircunterencia
uncua unen unica unidad unidades unidadparaambos unie uniendo unimo unimos unir unlado unna unnumero
unos unpunto unpuntom unscrito unsimbolo unto untos untriangulo untsegm uperficie usaban usan usaron
util utiliza utilizan uuartinneo uviuu uxiliar uyal vabcd vale valea valen valer valiosas valo valor
valora valores valorestan valormax valorx vamos variante varias varios vasijas vazamos vease veces
vehiculos veintidos velas velocidad vemos vemosque vendiendo venioa veoe verd verdade verdadero
verdaderos veremos verifica verifican veriico vert vertele vertice vertices verticesa viae vianngulo
vice viene viii vine virtud vivio vivos volu volumen volumenes vuaviviiuy vuelta vuelvan vull
vvituimduiidvia vvivs xico xiii xiste xterior xvii xviii xxiv xxix xxvi xxvii xxviii yacemos
yapartir ycomo ycomos ydafe yejercicios yettadas ylog yodiva yquelosladossonproporcionalesalos
ysustituyendo ytermina ytotal yuuv yuvv yviiliwo yvnliwonodmnil zabc zabe zabj zacb zamos zaob zaoc
zbcc zbcd zboa zboc zbyzc zcbd zcdh zcod zcyz zdob zdom zexxx zlab zlabc zlaod zldoc zmoc zmoe zmon
zona zors zrecto zzza
`;

export const GEOMETRIA_LEXICON: ReadonlySet<string> = new Set(WORDS.split(/\s+/).filter((word) => word !== ""));
