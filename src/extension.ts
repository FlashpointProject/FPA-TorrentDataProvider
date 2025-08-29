import * as flashpoint from 'flashpoint-launcher';
import * as path from 'path';
import * as fs from 'fs';
import WebTorrent from 'webtorrent';

const client = new WebTorrent();

export async function activate(context: flashpoint.ExtensionContext): Promise<void> {
  flashpoint.sources.registerDataProvider(TorrentDataProvider);
}

const TorrentDataProvider: flashpoint.GameDataProvider = {
  id: 'ds-torrent',
  name: 'Torrent Data Provider',
  async downloadGame(source, gameData, dataPacksFolderPath, abortSignal, onProgress, onDetails) {
    if (source.type !== 'fp-torrent') {
      return false;
    }

    // Check which torrents exist first
    const torrentsDir = path.join(flashpoint.extensionPath, 'torrents');
    const indexDir = path.join(flashpoint.extensionPath, 'indexes');
    fs.mkdirSync(torrentsDir, { recursive: true });
    const torrentList = fs.readdirSync(torrentsDir);

    const torrents: TorrentInfo[] = source.data.infoHashes;
    for (const torrentInfo of torrents) {
      const filePath = path.join(torrentsDir, torrentInfo.filename);
      const existingTorrent = torrentList.find(t => t === torrentInfo.filename);
      if (!existingTorrent) {
        // Try and download from the torrent file from the infohash
        await new Promise<void>((resolve, reject) => {
          try {
            const torrent = client.add(torrentInfo.infoHash);
            fs.promises.writeFile(filePath, torrent.torrentFile)
            .then(() => {
              client.remove(torrent);
              resolve();  
            })
            .catch(reject);        
          } catch (err) {
            reject(err);
          }
        })
      }

      // Torrent downloaded, download the index file if it hasn't yet
      const torrentIndexDir = path.join(indexDir, torrentInfo.filename, 'index');
      fs.mkdirSync(torrentIndexDir, { recursive: true });
      const indexFilePath = path.join(torrentIndexDir, 'fp-index.dat');
      if (!fs.existsSync(indexFilePath)) {
        const torrent = client.add(filePath);
        const indexFile = torrent.files.find(f => f.name.endsWith('fp-index.dat'));
        if (indexFile === undefined) {
          flashpoint.log.error(`Index file not found in torrent ${torrentInfo.filename}`);
          continue;
        }
        const buffer = await new Promise<Buffer>((resolve, reject) => {
          indexFile.getBuffer((err, buffer) => {
            if (buffer === undefined) {
              reject(err);
              return;
            }
            resolve(buffer);
          });
        });
        await fs.promises.writeFile(indexFilePath, buffer);
        client.remove(torrent);
      }

      // Read index file and try to find file we want to download
      const indexContent: IndexFileContent = JSON.parse(await fs.promises.readFile(indexFilePath, { encoding: 'utf-8' }));
      const innerFileName = path.join('Flashpoint Ultimate', 'Data', 'Games', getGameDataFilename(gameData));
      const destPath = path.join(flashpoint.config.flashpointPath, flashpoint.getPreferences().dataPacksFolderPath, getGameDataFilename(gameData));
      for (const zip in indexContent) {
        if (indexContent[zip][innerFileName] !== undefined) {
          const [length, offset] = indexContent[zip][innerFileName];
          flashpoint.log.debug(`Found file in ${zip} - ${innerFileName}`);
          
          const torrent = client.add(filePath);
          const file = torrent.files.find(f => f.name === zip);
          if (file !== undefined) {
            const stream = file.createReadStream({ start: offset, end: offset + length - 1});
            const writeStream = fs.createWriteStream(destPath);
            // Report progress
            let downloadedBytes = 0;
            stream.on('data', (chunk) => {
              downloadedBytes += chunk.length;
              if (onProgress) {
                onProgress(downloadedBytes / length);
              }
            });
            
            // Pipe the stream to the destination file
            await new Promise<void>((resolve, reject) => {
              stream.pipe(writeStream);
              writeStream.on('finish', () => {
                client.remove(torrent);
                resolve();
              });
              writeStream.on('error', (err) => {
                client.remove(torrent);
                reject(err);
              });
            });
          } else {
            flashpoint.log.error(`Zip listed in index not found in torrent?`);
          }
        }
      }
    }

    return true;
  },
}

export function getGameDataFilename(data: flashpoint.GameData) {
  const cleanDate = data.dateAdded.includes('T') ? data.dateAdded : `${data.dateAdded} +0000 UTC`;
  return `${data.gameId}-${(new Date(cleanDate)).getTime()}.zip`;
}

type IndexFileContent = {
  [k: string]: Record<string, FilePosition>
}

type FilePosition = [number, number]; // [length, offset]

type TorrentInfo = {
  filename: string;
  infoHash: string;
}