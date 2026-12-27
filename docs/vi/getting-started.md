# EVM Bulk Wallet Manager: hướng dẫn tiếng Việt

Đây là bản tiếng Việt của phần hướng dẫn sử dụng. Các tài liệu pháp lý, bảo mật và quyền riêng tư chỉ có bản tiếng Anh: [LICENSE](../../LICENSE), [DISCLAIMER.md](../../DISCLAIMER.md), [SECURITY.md](../../SECURITY.md), [PRIVACY.md](../../PRIVACY.md).

Ứng dụng chạy trên máy Windows của bạn, hoặc ngay trong trình duyệt, để quản lý **hàng chục ngàn ví** trên các mạng EVM như Ethereum, BNB Smart Chain, Base, Arbitrum: xem số dư, gom token từ nhiều ví về một ví, tự cấp phí gas rồi thu hồi phần dư.

Đây là bản tách riêng từ EVM Multi-Wallet Manager 2.0.1, có đủ các chức năng của bản đó. Điểm khác là Danh mục token: mỗi lần quét **chỉ đọc coin của mạng đang chọn, một số token có sẵn và các token bạn tự nhập contract**, không dò tìm token khác, nên vẫn nhanh khi có rất nhiều ví. Hai công cụ có cổng và dữ liệu riêng, chạy cùng lúc được.

Private key chỉ được dùng để ký ngay trên máy bạn. Địa chỉ ví và giao dịch đã ký thì phải gửi tới RPC.

> **Đọc trước khi dùng tiền thật:** phần mềm miễn phí theo giấy phép MIT, không có bảo hành, bạn tự chịu rủi ro khi dùng. Giao dịch blockchain không thể đảo ngược. Test tự động chỉ chạy trên chuỗi giả lập và mã nguồn chưa được đơn vị độc lập kiểm toán. Hãy làm quen bằng `DEMO.bat`, sau đó thử trên mạng thử nghiệm, rồi thử 1 ví với số tiền nhỏ. Làm lại như vậy với mỗi mạng mới.

## Bản web

Mở <https://bulk-evm-wallet-manager.pages.dev/app/>, không cần tải hay cài gì. Bản web chạy trên **mạng thật**, nên mọi giao dịch đều dùng tài sản thật.

- Bản web có sẵn 13 mạng chính. Muốn tự thêm mạng khác, bạn phải cho phép trang kết nối tới máy chủ ngoài danh sách cố định.
- Bản web đã được thử trên chuỗi giả lập, chưa thử bằng tiền thật. Lần thử import lớn nhất trên bản web là 3.000 khóa. Với hàng chục ngàn ví, hãy dùng bản Windows.
- Hãy kiểm tra thanh địa chỉ trước khi nhập private key hoặc seed phrase.
- Private key và dữ liệu nằm trong trình duyệt của bạn, trang web không nhận được. Xóa dữ liệu trình duyệt là mất danh sách ví, lịch sử và kho mã hóa. Bản web và bản Windows lưu ví riêng, không dùng chung.
- Mỗi lần chỉ mở được một tab. Giữ tab mở khi đang chuyển. Nếu lỡ đóng, hãy mở lại trang, nạp lại khóa rồi bấm **Tiếp tục**.
- Bản Windows an toàn hơn, vì mã không bị tải lại mỗi lần mở.

## Bản Windows

| Việc cần làm | Cách làm |
| --- | --- |
| Mở ứng dụng | Nhấp đúp `START.bat`. Chrome tự mở `http://localhost:3200` |
| Tắt ứng dụng | Nhấp đúp `STOP.bat` |
| Dùng thử, không có tiền thật | Nhấp đúp `DEMO.bat`, địa chỉ là `http://localhost:3300` |

Yêu cầu: Windows 11, Node.js 24 trở lên. Nếu máy chưa có Node.js, `START.bat` sẽ hiện hướng dẫn cài. Lần chạy đầu cần Internet và mất khoảng một phút để cài thư viện.

Nếu port 3200 đang bận, ứng dụng tự chuyển sang 3201, 3202… và mở đúng địa chỉ mới. Đóng tab Chrome **không** tắt ứng dụng, hãy dùng `STOP.bat`.

## Dùng lần đầu

1. **Dùng thử với `DEMO.bat`.** Cửa sổ lệnh in ra đường dẫn file ví mẫu, file khóa Master Gas Wallet và địa chỉ đích gợi ý. Đi hết một vòng: import ví, đặt Master Gas Wallet, chuyển token. Nhấn Ctrl+C để dừng (nếu Windows hỏi `Terminate batch job`, gõ `Y`), dữ liệu demo sẽ tự xóa.
2. **Mở bản thật bằng `START.bat`.** Mặc định là BNB Smart Chain. Chọn mạng khác, hoặc tự thêm mạng, ngay ở Dashboard. Xem [Chọn mạng](rpc-and-tokens.md#chọn-mạng).
3. **Import ví nguồn** ở trang Quản lý ví. Xem [Import nhiều ví](import-wallets.md).
4. **Xem danh sách token** ở trang Danh mục token. Các stablecoin chính của từng mạng đã có sẵn, cần token khác thì thêm contract. Xem [Thêm token](rpc-and-tokens.md#thêm-token).
5. **Đặt Master Gas Wallet** ở trang Gas Manager. Nên dùng ví riêng, chỉ nạp đủ coin trả gas trên từng mạng bạn dùng. Xem [Cấp gas và thu hồi](gas-funding-and-sweep.md).
6. **Chuyển token** ở trang Chuyển hàng loạt. Xem [Chuyển token hàng loạt](batch-transfer.md).

Mặc định private key chỉ nằm trong RAM và mất khi tắt ứng dụng. Muốn dùng lại lần sau, hãy tạo **kho mã hóa** trong Cài đặt → Bảo mật.

## Các trang

| Trang | Chức năng |
| --- | --- |
| Dashboard | Chọn mạng và tự thêm mạng, tổng số ví, coin, giá trị token, giao dịch đang chờ và thất bại |
| Quản lý ví | Import, xóa, xóa hàng loạt, tìm kiếm, sao chép, xuất CSV, làm mới |
| Danh mục token | Coin và token theo token hoặc theo ví, thêm, ẩn, xóa token, xuất CSV và Excel |
| Chuyển hàng loạt | Chọn coin hoặc token, ví nguồn, ví đích, chế độ chuyển, xem trước, xác nhận |
| Gas Manager | Master Gas Wallet, dự phòng, trần giá gas, thu hồi coin riêng |
| Lịch sử giao dịch | Từng đợt và từng giao dịch, link trang tra cứu, xuất CSV |
| Cài đặt | RPC của mạng đang chọn, số luồng, kho mã hóa, tự khóa |

## Tốc độ

Đo tháng 12/2026 trên một máy, với ví ngẫu nhiên và 15 yêu cầu mỗi giây cho mỗi RPC:

| Việc | Thời gian |
| --- | --- |
| Kiểm tra và import 30.000 khóa | khoảng 2 đến 4 giây, có hay không có kho mã hóa |
| Đọc 30.000 ví qua RPC công khai (coin và 3 token) | 6 đến 16 giây, tùy mạng |
| Xem trước đợt chuyển từ 15.000 ví (chuỗi giả lập) | khoảng 40 giây |
| Chạy đợt chuyển có cấp gas và thu hồi (chuỗi giả lập) | với 20 ví song song: khoảng 0,7 ví mỗi giây khi có 3 RPC ở mức 15 yêu cầu/giây, 0,5 khi chỉ có một, và 1,7 với một RPC ở mức 200 yêu cầu/giây |

Đợt chuyển chậm vì mỗi ví cần tới ba giao dịch nối tiếp nhau và khoảng 30 yêu cầu tới RPC. Ở mức 0,7 ví mỗi giây, 10.000 ví mất khoảng 4 giờ. Mặc định 3 ví song song chậm hơn nhiều (khoảng 0,2 ví mỗi giây): với đợt lớn, hãy đặt 20. Nếu có RPC riêng với hạn mức cao, hãy tăng **Giới hạn mỗi RPC** trong Cài đặt cho khớp. Trên mạng thật, thời gian còn tùy tốc độ ra block và độ ổn định của RPC công khai.

## Đổi ngôn ngữ

Ứng dụng luôn mở bằng tiếng Anh. Bấm nút **Language** (EN / VI) ngay dưới Settings ở cột bên trái để chuyển qua lại giữa tiếng Việt và tiếng Anh. Đổi được bất cứ lúc nào, kể cả khi đang nhập dở hoặc đang chạy giao dịch. Lựa chọn được giữ khi tab còn mở, kể cả sau khi tải lại trang. Lần mở ứng dụng kế tiếp lại bắt đầu bằng tiếng Anh.

- File CSV và Excel dùng ngôn ngữ đang chọn cho tiêu đề cột, loại giao dịch và câu lỗi.
- Để xóa kho mã hóa, gõ `DELETE VAULT` ở bản tiếng Anh hoặc `XOA KHO` ở bản tiếng Việt.
- Cửa sổ dòng lệnh của START.bat, STOP.bat, DEMO.bat chỉ có tiếng Anh.
- Tên nút và tên trang trong tài liệu này là tên hiện trên ứng dụng sau khi bạn chuyển sang tiếng Việt.

## Tài liệu

- [Import nhiều ví](import-wallets.md)
- [Chuyển token hàng loạt](batch-transfer.md)
- [Cấp gas và thu hồi](gas-funding-and-sweep.md)
- [Chọn mạng, cấu hình RPC và thêm token](rpc-and-tokens.md)
- [Bảo mật (tiếng Anh)](../../SECURITY.md)

## Cấu hình bằng file .env (không bắt buộc)

Mọi thứ đều chỉnh được trong giao diện. Nếu muốn dùng file, sao chép `.env.example` thành `.env`, sửa rồi khởi động lại. Giá trị nhập trong giao diện được ưu tiên hơn file. Lưu ý `.env` là file văn bản thường: API key nằm trong URL của RPC **không** được mã hóa ở đó, và đừng bao giờ ghi private key vào đó.

## Giới hạn đã biết

- **Chỉ đọc token bạn đã nhập.** Ứng dụng không báo các token khác có trong ví.
- **Đợt chuyển rất nhiều ví phải chạy nhiều giờ.** Xem [Tốc độ](#tốc-độ).
- **Bản xem trước dài chỉ thử một phần.** Khi có hơn 500 ví đủ điều kiện, ứng dụng chạy thử 500 ví. Mỗi ví vẫn được kiểm tra lại ngay trước khi chuyển.
- **Vài mạng còn sót lại một ít coin trong ví sau khi thu hồi:** Base, OP Mainnet, opBNB, Scroll, Arbitrum One.
- **Không có bridge và swap.** Tài sản ở mạng nào thì nằm nguyên mạng đó.
- **Chưa có tăng phí hay thay thế giao dịch bị kẹt.** Giao dịch chờ lâu được giữ ở trạng thái Pending và theo dõi nền.
- **Token tính phí khi chuyển:** ví đích nhận ít hơn số gửi. Ứng dụng hiện số thực nhận sau khi giao dịch xong, không đoán trước ở bản xem trước.
- **Giá USD** lấy từ DefiLlama và DexScreener, chỉ để tham khảo. Token không có giá hiện dấu "—", không tính vào tổng.
- **Mỗi lúc chỉ chạy một đợt giao dịch.** Trong một đợt, nhiều ví chạy song song.
- **Chỉ hỗ trợ private key và seed phrase tiếng Anh.** Không hỗ trợ ví cứng, seed phrase có thêm mật khẩu và đường dẫn ví khác.
- Mới chạy thử trên Windows 11 với Node.js 26.15.

## Xử lý sự cố

| Hiện tượng | Cách xử lý |
| --- | --- |
| START.bat báo chưa có Node.js | Cài theo hướng dẫn trên màn hình, **đóng cửa sổ** rồi chạy lại |
| START.bat báo ứng dụng đang chạy nhưng không phản hồi | Chạy `STOP.bat`, rồi `START.bat` |
| Cài thư viện thất bại | Kiểm tra Internet, chạy `STOP.bat`, chạy lại `START.bat` |
| Đợt giao dịch ghi "Bị gián đoạn" | Mở khóa hoặc import lại ví, mở đợt đó và bấm **Tiếp tục** |
| Tất cả RPC báo lỗi | Cài đặt → Mạng và RPC → kiểm tra lại, hoặc thêm RPC riêng |
| "Giá gas mạng vượt trần đã đặt" | Chờ gas giảm, hoặc tăng trần ở Gas Manager |

Nhật ký nằm ở `logs/app.log` (lần chạy trước: `logs/app.previous.log`) và không chứa private key.

**Sao lưu:** tắt ứng dụng rồi chép thư mục `data`. Đây không thay cho bản sao private key của bạn: quên mật khẩu kho là không khôi phục được.

## Dành cho lập trình viên

Xem [README](../../README.md#development) và [CONTRIBUTING.md](../../CONTRIBUTING.md) (tiếng Anh). Để chạy demo với nhiều ví, đặt biến môi trường `DEMO_WALLETS`, ví dụ `DEMO_WALLETS=30000`, rồi chạy `npm run demo`.
