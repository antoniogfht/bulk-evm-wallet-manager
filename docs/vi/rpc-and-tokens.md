# Chọn mạng, cấu hình RPC và thêm token

## Chọn mạng

Bấm tên mạng trong khung **Mạng lưới** ở **Dashboard**. Mọi trang khác sẽ hiện theo mạng đó: số dư, token, số dư Master Gas Wallet, cài đặt gas và các đợt chuyển mới. Khi đang chạy một đợt thì không đổi mạng được.

Ví dùng chung cho mọi mạng. Lần đầu mở một mạng, ứng dụng tự đọc số dư của tất cả ví trên mạng đó.

### Tự thêm mạng

1. Bấm **Thêm mạng** ở Dashboard.
2. Tìm mạng theo tên, coin hoặc chain ID, hoặc dán **RPC URL** rồi bấm **Kiểm tra**. Ứng dụng đọc chain ID, giá gas và tự nhận ra cách mạng thu phí.
3. So tên, ký hiệu coin và trang tra cứu với trang chính thức của mạng, rồi bấm **Thêm và dùng mạng này**.

Với bản web, bạn phải cho phép mạng tự thêm trước, rồi trang tải lại. Từ lúc đó trang được phép kết nối tới mọi địa chỉ https, thay vì chỉ một danh sách máy chủ cố định. Bạn có thể tắt lại trong Cài đặt.

| Thông báo | Ý nghĩa |
| --- | --- |
| RPC này là của mạng …, đã có trong danh sách | Chọn mạng đó ở Dashboard. Muốn dùng RPC này cho nó thì nhập trong Cài đặt |
| Chain ID … không có trong danh sách mạng công khai | Mạng riêng, mạng rất mới, hoặc RPC không đúng như tên gọi. Chỉ tiếp tục khi bạn biết rõ |
| Mạng này tính phí theo cách ứng dụng không dự đoán được | Chưa hỗ trợ, ví dụ Mantle và ZKsync Era |
| Không kết nối được RPC này | RPC đang lỗi, sai URL, hoặc không nhận yêu cầu từ trang web (bản web) |

Hãy thử một ví với số tiền nhỏ trước. Cách tính phí đã được so với giao dịch thật trên các mạng có sẵn và khoảng 20 mạng khác, không phải mọi mạng trong danh sách.

**Gỡ mạng này** ở Dashboard chỉ gỡ mục đó trong ứng dụng. Tài sản và lịch sử vẫn còn. Mạng còn đợt chuyển chưa xong thì không gỡ được.

### Mạng thử nghiệm

Bản Windows có sẵn **BNB Smart Chain Testnet** và **Ethereum Sepolia**. Lấy coin thử miễn phí từ faucet chính thức.

## RPC

RPC là cổng để đọc và gửi dữ liệu lên một mạng. Mỗi mạng có sẵn trong ứng dụng đi kèm từ 2 đến 4 RPC công khai, ứng dụng tự chuyển sang cái khác khi một cái lỗi. Đọc 30.000 ví bằng các RPC này mất 6 đến 16 giây, nên để quét số dư thì thường không cần cấu hình gì.

Nên thêm RPC riêng khi chạy đợt chuyển lớn, hoặc hay gặp lỗi quá giới hạn:

1. Đăng ký một nhà cung cấp có hỗ trợ mạng đó và lấy URL `https://…`.
2. Chọn mạng ở Dashboard, vào **Cài đặt → Mạng và RPC**, mỗi dòng một URL, tối đa 10.
3. Bấm lưu. Ứng dụng kiểm tra chain ID và từ chối RPC của mạng khác.

Với bản web, ô nhập chỉ hiện sau khi bạn cho phép mạng và RPC riêng. RPC riêng được ưu tiên dùng trước. URL không hiện lại sau khi lưu vì thường chứa API key. Nếu chưa tạo kho mã hóa, RPC riêng mất khi tắt ứng dụng.

| Thông số | Mặc định | Ghi chú |
| --- | --- | --- |
| Giới hạn mỗi RPC | 15 yêu cầu/giây | Giảm nếu bị báo quá giới hạn, tăng nếu gói trả phí cho phép |
| Chờ RPC tối đa | 12.000 mili giây | |
| Dùng thêm RPC công khai khi RPC riêng lỗi | Bật | Tắt nếu chỉ muốn lộ địa chỉ ví cho một nhà cung cấp |
| Số ví song song | 3 | Tăng tới 20 cho đợt lớn. Giảm nếu RPC báo quá giới hạn |
| Số block xác nhận | 2 đến 5, tùy mạng | Tăng khi chuyển số tiền lớn |

## Token

Mỗi lần quét chỉ đọc coin của mạng đang chọn và các token trong danh sách của bạn, không đọc gì khác. Danh sách trống thì chỉ đọc coin.

### Token có sẵn

Các token sau có trong danh sách ngay từ đầu. Contract nằm trong `server/core/defaultTokens.ts`.

| Mạng | Token |
| --- | --- |
| Ethereum | USDT, USDC, DAI, USDS |
| BNB Smart Chain | USDT, USDC, FDUSD, DAI, USD1 |
| Base | USDC, LUSDT và USDC.e của Lucid |
| Arbitrum One | USDC, USD₮0 |
| OP Mainnet | USDC, USD₮0, LUSDT và USDC.e của Lucid |
| Polygon | USDC, USDT0, LUSDT và USDC.e của Lucid |
| Avalanche | USDt, USDC |
| opBNB | USDT, FDUSD |
| Linea | USDC, LUSDT và USDC.e của Lucid |
| Scroll | USDC |
| Gnosis | USDC.e, EURe |
| Celo | USDC, USD₮ |
| Sonic | USDC, USDT |

Bạn có thể ẩn hoặc xóa các token này. Token đã xóa không tự quay lại khi mở lại ứng dụng. Mạng thử nghiệm và mạng bạn tự thêm không có token sẵn.

### Thêm token

1. Mở **Danh mục token → Thêm token**.
2. Dán contract address, mỗi dòng một địa chỉ, tối đa 200 cho mỗi mạng. Lấy địa chỉ từ trang chính thức của token hoặc từ trang tra cứu, vì có nhiều token giả trùng tên.
3. Bấm **Thêm token**. Tên, ký hiệu và số thập phân được đọc từ mạng. Dòng không phải token sẽ được báo lỗi và giữ lại trong ô nhập.

Sau đó ứng dụng đọc số dư của tất cả ví cho token mới. Mỗi mạng có danh sách riêng, vì cùng một token có contract khác nhau trên từng mạng.

Mỗi token là thêm một lần đọc cho mỗi ví, nên danh sách càng ngắn thì quét càng nhanh.

### Ẩn và xóa

- **Ẩn:** token vẫn nằm trong danh sách nhưng không được đọc nữa. Khi hiện lại, ứng dụng đọc lại tất cả ví.
- **Xóa:** gỡ token và số dư đã lưu khỏi ứng dụng. Tài sản của bạn không đổi.

### Đọc lại số dư

- **Quét số dư** đọc lại toàn bộ. Việc này cũng tự chạy sau khi import ví và sau khi thêm token.
- Có thể dừng giữa chừng. Phần đã đọc được giữ lại, ứng dụng báo còn bao nhiêu ví chưa đọc.
- Khi đọc lỗi, số dư cũ được giữ và ví đó bị đánh dấu, không bao giờ bị ghi thành 0.
- **Tự làm mới:** Cài đặt → Tự làm mới số dư. Mặc định tắt.

Muốn xem một ví cụ thể: chọn **Theo ví** rồi dán địa chỉ ví vào ô tìm kiếm.

### Token đặc biệt

Trên Polygon và Celo, coin của mạng cũng có một contract giống token. Ứng dụng không nhận nó làm token, vì chuyển nó đi là chuyển luôn phần coin cần để trả phí. Hãy chuyển coin theo cách thông thường.

Token có tên chứa đường link hoặc lời mời nhận thưởng bị gắn cảnh báo. Đừng mở link.
